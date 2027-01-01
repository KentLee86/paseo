import { z } from "zod";

// The `push-config` RPC between a host's publisher plugin and the app (rollout plan 2.3). `token` is
// the topic's read token; the publish token never leaves the host, and a strict schema refuses a
// reply that carries anything else.

export const PUSH_CONFIG_PLUGIN_ID = "live-status-publisher";
export const PUSH_CONFIG_METHOD = "push-config";

export const PushConfigSchema = z.strictObject({
  v: z.literal(1),
  /** First 12 hex digits of the SHA-256 of `{url, topic, token, keepaliveMs}`. */
  rev: z.string().regex(/^[0-9a-f]{12}$/),
  url: z.string().regex(/^https:\/\/\S+$/),
  topic: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  token: z.string().min(1),
  keepaliveMs: z.number().int().positive(),
});

export type PushConfig = z.infer<typeof PushConfigSchema>;
