/** Browser ownership belongs to the mounted application host. No server request registry exists here. */
export function registerServerDisposal(_id: string, _dispose: () => Promise<void>): void {}
export function openRenderingScope(_id: string): void {}
export async function closeRenderingScope(_id: string): Promise<void> {}
