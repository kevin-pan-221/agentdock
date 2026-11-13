export interface ProviderAdapter {
 readonly provider: 'codex'|'claude';
 probe(): Promise<{auth:'blocked'; reason:'runtime_unqualified'; capabilities:readonly string[]}>;
}
// Subscription credentials stay in the supported CLI's local credential store.
// No executable adapter is enabled until pinned native contracts and isolation pass qualification.
class SubscriptionAdapter implements ProviderAdapter {
 constructor(readonly provider:'codex'|'claude') {}
 async probe() {return {auth:'blocked' as const,reason:'runtime_unqualified' as const,capabilities:[]};}
}
export const adapters = {codex:new SubscriptionAdapter('codex'),claude:new SubscriptionAdapter('claude')};
