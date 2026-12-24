/** Fresh sessions never read or write the named account's saved authentication. */
export function sessionStatePath(args: { fresh?: number; stash?: string; storagePath: string }): string | null {
  return (args.fresh ? args.stash : args.storagePath) || null;
}
