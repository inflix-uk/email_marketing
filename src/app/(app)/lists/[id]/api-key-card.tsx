"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/layout";
import type { ApiKeyInfo } from "@/lib/api/keys";
import { CopyBox } from "../../forms/copy-box";
import type { ApiKeyState } from "../actions";

// "Connect another app" box on a list's page: generate an API key that another
// app (e.g. the Zextons admin) uses to add its sign-ups to this list.

function formatDay(d: Date | string | null): string {
  if (!d) return "never";
  return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function ApiKeyCard({
  listId,
  keys,
  canManage,
  generate,
  revoke,
  className,
}: {
  listId: string;
  keys: ApiKeyInfo[];
  canManage: boolean;
  generate: (prev: ApiKeyState) => Promise<ApiKeyState>;
  revoke: (keyId: string) => Promise<void>;
  className?: string;
}) {
  const [state, formAction] = useActionState(generate, {});

  return (
    <Card className={className}>
      <CardHeader title="Connect another app" description="For example the Zextons admin: its newsletter sign-ups join this list." />
      <CardBody className="space-y-4">
        {state.key ? (
          <div className="space-y-3 rounded-md bg-emerald-50 p-3 ring-1 ring-inset ring-emerald-200">
            <p className="text-sm font-medium text-emerald-900">Copy this key now. It is shown only once.</p>
            <CopyBox label="API key" value={state.key} />
            <CopyBox label="List ID" value={listId} />
            <p className="text-xs text-emerald-900">
              In the Zextons admin, open Subscribers, then Marketing list, paste both and click Save.
            </p>
          </div>
        ) : null}
        {state.error ? <p className="text-sm text-red-600">{state.error}</p> : null}

        {canManage ? (
          <form action={formAction}>
            <SubmitButton variant="secondary" pendingText="Generating...">
              Generate API key
            </SubmitButton>
          </form>
        ) : (
          <p className="text-sm text-slate-500">Only an admin can generate API keys.</p>
        )}

        {keys.length > 0 ? (
          <div className="space-y-2 border-t border-slate-200 pt-3">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Keys in use</p>
            {keys.map((k) => (
              <div key={k.id} className="flex items-center justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-mono text-xs text-slate-800">{k.prefix}…</p>
                  <p className="truncate text-xs text-slate-500">
                    {k.name} · last used {formatDay(k.lastUsedAt)}
                  </p>
                </div>
                {canManage ? (
                  <form action={revoke.bind(null, k.id)}>
                    <SubmitButton variant="ghost" size="sm" pendingText="Deleting..." aria-label={`Delete key ${k.prefix}`}>
                      Delete
                    </SubmitButton>
                  </form>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
