export type PreflightLine = { level: "OK" | "WARN" | "FAIL"; text: string };
export function evaluate(input: {
  live: boolean;
  account: Record<string, unknown>;
  prices: Record<string, unknown>[];
  portal: Record<string, unknown> | undefined;
  webhook: Record<string, unknown> | undefined;
  webhookUrl: string | undefined;
}): PreflightLine[];
