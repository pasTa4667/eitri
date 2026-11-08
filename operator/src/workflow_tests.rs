use super::*;
use core::prelude::v1::test;

fn view(state: &str, version: u64) -> Snapshot {
    serde_json::from_value(json!({
        "protocol": 1, "bootId": "boot", "mode": "scripted", "cases": [], "selected": null,
        "workflow": { "state": state, "version": version, "remoteStatusStale": state != "running" }
    }))
    .unwrap()
}
fn idle_client() -> (Client, mpsc::Receiver<Job>) {
    let (jobs, receiver) = mpsc::sync_channel(32);
    let (artifact_jobs, _) = mpsc::sync_channel(1);
    (
        Client {
            jobs,
            artifact_jobs,
            update: Arc::new(Mutex::new(Update::default())),
            selection: Arc::new(Mutex::new(None)),
            generation: Arc::new(AtomicU64::new(1)),
            stopped: Arc::new(AtomicBool::new(false)),
        },
        receiver,
    )
}
#[test]
fn workflow_projection_requires_known_state_version_and_freshness() {
    let c = Connection {
        protocol: 1,
        boot_id: "boot".into(),
        url: String::new(),
        capability: String::new(),
    };
    for state in ["stopped", "running", "stopping"] {
        assert!(valid(&view(state, 1), &c));
    }
    assert!(!valid(&view("running", 0), &c));
    assert!(!valid(&view("running", 9_007_199_254_740_992), &c));
    let mut value = serde_json::to_value(json!({
        "protocol": 1, "bootId": "boot", "mode": "scripted", "cases": [], "selected": null
    }))
    .unwrap();
    assert!(serde_json::from_value::<Snapshot>(value.clone()).is_err());
    value["workflow"] = json!({"state":"ready", "version":1, "remoteStatusStale":true});
    assert!(serde_json::from_value::<Snapshot>(value.clone()).is_err());
    value["workflow"] = json!({"state":"stopped", "version":1});
    assert!(serde_json::from_value::<Snapshot>(value).is_err());
    let mut inconsistent = view("stopping", 1);
    inconsistent.workflow.remote_status_stale = false;
    assert!(!valid(&inconsistent, &c));
}
#[test]
fn global_commands_require_current_projection_and_bind_boot_and_workflow_version() {
    let (client, jobs) = idle_client();
    assert!(
        client
            .command(json!({"type":"start-workflow"}), Some(1))
            .is_err()
    );
    client
        .update
        .lock()
        .unwrap()
        .apply_snapshot(view("stopped", 11), 1, &None);
    assert!(
        client
            .command(json!({"type":"start-workflow"}), Some(7))
            .is_err()
    );
    let id = client
        .command(json!({"type":"start-workflow"}), Some(11))
        .unwrap();
    let Job::Command(body, boot) = jobs.try_recv().unwrap() else {
        panic!("expected command")
    };
    assert_eq!(
        body,
        json!({"requestId":id,"intent":{"type":"start-workflow"},"expectedControlVersion":11})
    );
    assert_eq!(boot.as_deref(), Some("boot"));
    assert_eq!(
        client
            .update
            .lock()
            .unwrap()
            .workflow
            .as_ref()
            .unwrap()
            .1
            .state,
        WorkflowState::Stopped
    );
    client
        .update
        .lock()
        .unwrap()
        .apply_snapshot(view("running", 12), 1, &None);
    assert!(
        client
            .command(json!({"type":"start-workflow"}), Some(12))
            .is_err()
    );
    assert!(
        client
            .command(json!({"type":"stop-workflow"}), Some(11))
            .is_err()
    );
    client
        .command(json!({"type":"stop-workflow"}), Some(12))
        .unwrap();
    let Job::Command(body, _) = jobs.try_recv().unwrap() else {
        panic!("expected command")
    };
    assert_eq!(body["expectedControlVersion"], 12);
    client
        .update
        .lock()
        .unwrap()
        .apply_snapshot(view("stopping", 13), 1, &None);
    for intent in ["start-workflow", "stop-workflow"] {
        assert!(client.command(json!({"type":intent}), Some(13)).is_err());
    }
    client.update.lock().unwrap().disconnect();
    assert!(
        client
            .command(json!({"type":"start-workflow"}), Some(13))
            .is_err()
    );
    assert!(
        jobs.try_recv().is_err(),
        "disconnect/reconnect must never enqueue Start"
    );
    client
        .update
        .lock()
        .unwrap()
        .apply_snapshot(view("stopping", 13), 2, &None);
    assert_eq!(
        client
            .update
            .lock()
            .unwrap()
            .snapshot
            .as_ref()
            .unwrap()
            .workflow
            .state,
        WorkflowState::Stopping
    );
    assert!(jobs.try_recv().is_err());
}
#[test]
fn delayed_refresh_and_old_boot_frames_cannot_undo_stopping_or_restart_off() {
    let mut update = Update::default();
    update.apply_snapshot(view("stopping", 13), 1, &None);
    update.apply_snapshot(view("stopped", 11), 1, &None);
    assert_eq!(
        update.snapshot.as_ref().unwrap().workflow.state,
        WorkflowState::Stopping
    );
    update.disconnect();
    update.apply_snapshot(view("stopped", 11), 2, &None);
    assert!(
        update.workflow.is_none(),
        "old refresh cannot restore connected controls"
    );
    let mut restarted = view("stopped", 14);
    restarted.boot_id = "new-boot".into();
    update.apply_snapshot(restarted, 2, &None);
    update.apply_snapshot(view("running", 12), 1, &None);
    assert_eq!(update.snapshot.as_ref().unwrap().boot_id, "new-boot");
    assert_eq!(
        update.snapshot.as_ref().unwrap().workflow.state,
        WorkflowState::Stopped
    );
}

#[test]
fn controller_rejections_are_finite_actionable_and_never_reported_as_acceptance() {
    assert!(
        command_result(
            200,
            &json!({"requestId":"id","disposition":"accepted"}),
            "id"
        )
        .is_ok()
    );
    assert!(
        command_result(
            200,
            &json!({"requestId":"other","disposition":"accepted"}),
            "id"
        )
        .is_err()
    );
    for (code, message) in [
        ("stale-control-version", "State changed"),
        ("workflow-stopped", "Workflow is stopped"),
        ("workflow-stopping", "Workflow is Stopping"),
        ("sign-in-required", "Sign-in required"),
        ("workflow-not-ready", "Workflow not ready"),
        ("controller-unavailable", "Controller unavailable"),
    ] {
        assert!(
            command_result(400, &json!({"error":code}), "id")
                .unwrap_err()
                .starts_with(message)
        );
    }
    assert!(
        !command_result(500, &json!({"error":"secret untrusted raw error"}), "id")
            .unwrap_err()
            .contains("secret")
    );
}
