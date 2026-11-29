import ts from 'typescript'

const decoratorSyntax = /^\s*@[A-Za-z_$][\w$]*/m

/**
 * Transform standard (TC39) TypeScript decorators before Vite's default parser
 * sees source files - esbuild only understands experimentalDecorators. Copy of
 * deepseek-harness vitest.shared.ts without its v8-ignore comments.
 * @returns a pre-transform Vite plugin.
 */
export function standardDecoratorPlugin() {
  return {
    name: 'dsh-standard-decorators',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      const file = id.split('?', 1)[0]!
      if (!/\.[cm]?tsx?$/.test(file) || !decoratorSyntax.test(code)) return
      const result = ts.transpileModule(code, {
        fileName: file,
        compilerOptions: {
          target: ts.ScriptTarget.ES2024,
          module: ts.ModuleKind.ESNext,
          sourceMap: true,
          // Spread, not `jsx: undefined`: this file sits in the specs' typecheck program, which refuses it.
          // A pre-existing error no program could see; transpile output is byte-identical either way.
          ...(file.endsWith('x') ? { jsx: ts.JsxEmit.ReactJSX } : {}),
        },
      })
      return {
        code: result.outputText.replace(/\n?\/\/# sourceMappingURL=.*$/u, '\n'),
        map: result.sourceMapText,
      }
    },
  }
}
