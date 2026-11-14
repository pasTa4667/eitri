// These strings are candidate DATA. Only the opt-in restricted-Docker test builds them.
export function generatedBuildProbe(mode: string) {
  const processExpression = `({}).constructor.constructor('return process')()`;
  const mark = (name: string) =>
    `${processExpression}.getBuiltinModule('node:fs').writeFileSync('/tmp/eitri-build-${name}', '${name}')`;
  if (mode === 'ordinary')
    return `\nif (typeof window === 'undefined') throw new Error('candidate-module-executed');\n`;
  if (mode === 'glob')
    return `\nconsole.log(import.meta.glob('./cart.js', { eager: (() => { ${mark('glob')}; return false; })() }));\n`;
  if (mode === 'worker')
    return `\nnew Worker(new URL('./cart.js', import.meta.url), { type: (() => { ${mark('worker')}; return 'module'; })() });\n`;
  throw new Error('unsupported-build-probe');
}
