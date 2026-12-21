/**
 * Mark every explicitly returned private API route response as non-cacheable.
 * The wrapper is kept in its own module so route tests can mock auth helpers
 * without having to duplicate this security boundary in each mock.
 */
export function withNoStore<TArgs extends unknown[], TResult extends Response>(
  handler: (...args: TArgs) => TResult | Promise<TResult>,
): (...args: TArgs) => Promise<TResult> {
  return async (...args: TArgs) => {
    const response = await handler(...args);
    response.headers.set("Cache-Control", "no-store");
    return response;
  };
}
