// Who is signed in, at the end of every screen's header, on the app server's
// build: the avatar, the name and Sign out; a quiet Sign in link when signed
// out; nothing when sign-in is off. See specs/screens/account.md. Display
// only: the server decides every access. Never in the static build, which
// leaves this file out.

import { useState } from "react";
import { useLocation } from "react-router";
import { loginHref, returnPath, shownName, useSignIn } from "@/lib/account.ts";
import { cn } from "@/lib/utils.ts";

const PROVIDER_NAMES: Record<string, string> = { github: "GitHub" };

/** A round picture, 24 pixels; the first letter of the name when there is none or it fails. Decorative: the name is beside it. */
export function Avatar({ url, name }: { url: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (url === null || failed) {
    return (
      <span
        aria-hidden="true"
        data-avatar="fallback"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700 uppercase"
      >
        {Array.from(name)[0] ?? "?"}
      </span>
    );
  }
  return (
    <img
      src={url}
      alt=""
      width={24}
      height={24}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      data-avatar="image"
      className="size-6 shrink-0 rounded-full bg-slate-200 object-cover"
    />
  );
}

/** The control itself. `className` places it; it draws nothing when sign-in is off. */
export function AccountControl({ className }: { className?: string }) {
  const me = useSignIn();
  const { pathname } = useLocation();
  if (me === null) {
    return null;
  }
  if (!me.signedIn) {
    const returnTo = returnPath(pathname);
    return (
      <div className={cn("flex items-center gap-3", className)} data-account="signed-out">
        {me.providers.map((provider) => (
          <a
            key={provider.id}
            href={loginHref(provider.loginPath, returnTo)}
            className="inline-flex min-h-11 items-center text-sm underline"
          >
            {me.providers.length === 1
              ? "Sign in"
              : `Sign in with ${PROVIDER_NAMES[provider.id] ?? provider.id}`}
          </a>
        ))}
      </div>
    );
  }
  const name = shownName(me);
  return (
    <div
      role="group"
      aria-label="Your account"
      className={cn("flex min-w-0 items-center gap-2 text-sm", className)}
      data-account="signed-in"
    >
      <Avatar key={me.avatarUrl ?? ""} url={me.avatarUrl} name={name} />
      <span className="max-w-24 truncate font-medium sm:max-w-48" title={name} data-account-name>
        {name}
      </span>
      <form method="post" action="/auth/logout">
        <button
          type="submit"
          className="min-h-11 rounded-md px-2 underline hover:bg-muted"
          data-account-sign-out
        >
          Sign out
        </button>
      </form>
    </div>
  );
}
