"use client";

import { useState, type FormEvent } from "react";
import { Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApiTokens, useCreateApiToken, useRevokeApiToken, type ApiTokenRow } from "@/hooks/use-api-tokens";
import { TOKEN_SCOPES, type TokenScope } from "@/lib/auth/token-scopes";

const EXPIRY_DAYS = [7, 30, 90, 365];
const SCOPES = Object.entries(TOKEN_SCOPES) as [TokenScope, string][];

const day = (d: string) => new Date(d).toLocaleDateString();

function TokenRow({ token }: { token: ApiTokenRow }) {
  const revoke = useRevokeApiToken();
  // Read once per mount: a token that expires while the page is open shows it on the next visit.
  const [now] = useState(() => Date.now());
  const expired = new Date(token.expiresAt).getTime() <= now;
  return (
    <li className="flex items-start justify-between gap-3 py-3">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium break-words">{token.name}</p>
        <div className="flex flex-wrap gap-1">
          {token.scopes.map((s) => <Badge key={s} variant="secondary" className="font-mono">{s}</Badge>)}
        </div>
        <p className="text-xs text-muted-foreground">
          <span className={expired ? "text-destructive" : undefined}>
            {expired ? "Expired" : "Expires"} {day(token.expiresAt)}
          </span>
          {" · "}
          {token.lastUsedAt ? `Last used ${new Date(token.lastUsedAt).toLocaleString()}` : "Never used"}
        </p>
      </div>
      <ConfirmButton
        label="Revoke token"
        icon={Trash2}
        confirmText={`Scripts that use "${token.name}" stop working at once. This can't be undone.`}
        pending={revoke.isPending}
        onConfirm={() =>
          revoke.mutate(token._id, {
            onSuccess: () => toast.success(`Revoked "${token.name}"`),
            onError: (err) => toast.error(err.message),
          })
        }
        trigger={
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label={`Revoke token ${token.name}`}>
            <Trash2 className="h-4 w-4" />
          </Button>
        }
      />
    </li>
  );
}

/** Shows a new token once; closing the dialog forgets it. */
function NewTokenDialog({ token, onClose }: { token: string | null; onClose: () => void }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token ?? "");
      toast.success("Token copied");
    } catch {
      // No clipboard access over plain HTTP.
      toast.error("Copy it by hand: the browser blocked the clipboard");
    }
  };
  return (
    <Dialog open={token !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy your new token</DialogTitle>
          <DialogDescription>
            It is shown only this once. Keep it like a password: whoever has it can act as you.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input readOnly value={token ?? ""} className="font-mono text-xs" aria-label="New API token" onFocus={(e) => e.target.select()} />
          <Button variant="outline" size="icon" aria-label="Copy token" onClick={copy}>
            <Copy className="h-4 w-4" />
          </Button>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** API tokens section of the profile page. */
export function ApiTokens() {
  const { data: tokens, isLoading, error } = useApiTokens();
  const create = useCreateApiToken();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<TokenScope[]>(["jobs:read"]);
  const [expiresInDays, setExpiresInDays] = useState(90);
  const [newToken, setNewToken] = useState<string | null>(null);

  const toggle = (scope: TokenScope, on: boolean) =>
    setScopes((prev) => (on ? [...prev, scope] : prev.filter((s) => s !== scope)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ name, scopes, expiresInDays }, {
      onSuccess: (res) => {
        setNewToken(res.token);
        setName("");
      },
      onError: (err) => toast.error(err.message),
    });
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          <KeyRound className="h-4 w-4" /> API tokens
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-muted-foreground">
          A token lets a script use the portal as you, without your password.
        </p>

        {isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-label="Loading tokens" />
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : tokens?.length ? (
          <ul className="divide-y border-y">
            {tokens.map((t) => <TokenRow key={t._id} token={t} />)}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">You have no tokens.</p>
        )}

        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_160px] gap-3">
            <div>
              <Label htmlFor="token-name">Name</Label>
              <Input id="token-name" value={name} maxLength={80} placeholder="Nightly job check" onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="token-expiry">Expires after</Label>
              <select
                id="token-expiry"
                className="flex h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(Number(e.target.value))}
              >
                {EXPIRY_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}
              </select>
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Permissions</legend>
            {SCOPES.map(([scope, label]) => (
              <label key={scope} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={scopes.includes(scope)} onChange={(e) => toggle(scope, e.target.checked)} />
                {label} <span className="font-mono text-xs text-muted-foreground">{scope}</span>
              </label>
            ))}
          </fieldset>
          <Button type="submit" disabled={create.isPending || !name.trim() || scopes.length === 0}>
            {create.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            Create token
          </Button>
        </form>
      </CardContent>

      <NewTokenDialog token={newToken} onClose={() => { setNewToken(null); create.reset(); }} />
    </Card>
  );
}
