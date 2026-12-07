// `0to1 connect packs` and setup step "packs": optional community skill packs and extra MCP servers.
// STUB — implemented by the packs builder. Contract: run(ctx, o) → {status, detail}; detect(ctx) → boolean.
export async function runPacks(ctx, o) { return { status: 'pending', detail: 'skill packs are not built yet' }; }
export function packsDone(ctx) { return false; }
