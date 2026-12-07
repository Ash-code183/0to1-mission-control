// `0to1 connect import` and setup step "import": bring in an existing Claude Code setup.
// STUB — implemented by the import builder. Contract: run(ctx, o) → {status, detail}; detect(ctx) → boolean.
export async function runImport(ctx, o) { return { status: 'pending', detail: 'import is not built yet' }; }
export function importDone(ctx) { return false; }
