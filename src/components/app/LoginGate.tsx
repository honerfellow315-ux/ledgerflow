import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Eye, EyeOff, FileText, LockKeyhole, ShieldCheck, TrendingUp, Wallet } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { login, logout, me } from "@/lib/actions/auth";
import { unwrap } from "@/lib/unwrap";

type LoginErrors = { username?: string | undefined; password?: string | undefined };

/** Signs out on the server, then reloads so no ledger data stays in memory. */
export async function signOutAndReload() {
  try {
    await logout();
  } catch {
    /* even if the call fails, reload */
  }
  window.location.reload();
}

/**
 * Administrator sign-in screen.
 *
 * Credentials are checked against the admin_users table (see
 * drizzle/schema.ts + scripts/create-admin.ts). A successful login sets an
 * httpOnly session cookie; `me()` checks that cookie on load.
 */
export function LoginGate({ children }: { children: ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [errors, setErrors] = useState<LoginErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    unwrap(me())
      .then((user) => setIsAuthenticated(Boolean(user)))
      .catch(() => setIsAuthenticated(false))
      .finally(() => setIsReady(true));
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");

    const nextErrors: LoginErrors = {};
    if (!username) nextErrors.username = "Enter your username.";
    if (!password) nextErrors.password = "Enter your password.";

    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      const res = await unwrap(login({ data: { username, password } }));
      if (res.status !== "ok") {
        setFormError(res.message);
        return;
      }
      // Don't trust the login call alone: confirm the session cookie really works.
      const user = await unwrap(me());
      if (!user) throw new Error("No session after login");
      setIsAuthenticated(true);
    } catch {
      setFormError("Incorrect username or password.");
    } finally {
      setSubmitting(false);
    }
  }

  if (!isReady) {
    // Same dark background as the login screen, so nothing flashes while the session is checked.
    return (
      <main className="lf-login lf-login-splash-screen">
        <div className="lf-login-bg" aria-hidden="true" />
        <div className="lf-login-splash">
          <Brand />
        </div>
      </main>
    );
  }

  if (isAuthenticated) return children;

  return (
    <main className="lf-login">
      <div className="lf-login-bg" aria-hidden="true">
        <span className="lf-login-aurora lf-login-aurora-a" />
        <span className="lf-login-aurora lf-login-aurora-b" />
        <span className="lf-login-grid" />
      </div>

      <section className="lf-login-hero">
        <Brand />
        <div className="lf-login-copy">
          <p className="lf-login-eyebrow">Accounts receivable control</p>
          <h1>Clear oversight of every client account.</h1>
          <p className="lf-login-lead">
            Review invoices, record payments and monitor outstanding balances from one organised
            workspace.
          </p>

          <ul className="lf-login-points">
            <li>
              <span>
                <FileText className="size-4" aria-hidden="true" />
              </span>
              Invoices, credit notes and statements in one place
            </li>
            <li>
              <span>
                <Wallet className="size-4" aria-hidden="true" />
              </span>
              Payments matched to what each client still owes
            </li>
            <li>
              <span>
                <TrendingUp className="size-4" aria-hidden="true" />
              </span>
              Margins and overdue money, always up to date
            </li>
          </ul>
        </div>

        {/* Decorative ledger preview (no real figures): gives the page depth. */}
        <div className="lf-login-preview" aria-hidden="true">
          <div className="lf-login-preview-top">
            <i />
            <i />
            <i />
            <b />
          </div>
          <div className="lf-login-preview-body">
            <div className="lf-login-preview-rows">
              <span style={{ width: "86%" }} />
              <span style={{ width: "64%" }} />
              <span style={{ width: "78%" }} />
              <span style={{ width: "52%" }} />
            </div>
            <div className="lf-login-preview-bars">
              <em style={{ height: "38%" }} />
              <em style={{ height: "62%" }} />
              <em style={{ height: "48%" }} />
              <em style={{ height: "82%" }} />
              <em style={{ height: "68%" }} />
              <em style={{ height: "96%" }} />
            </div>
          </div>
        </div>
        <p className="lf-login-foot">LedgerFlow Receivables Suite</p>
      </section>

      <section className="lf-login-side">
        <div className="lf-login-card">
          <div className="lf-login-mobile-brand">
            <Brand />
          </div>
          <div className="mb-7">
            <span className="lf-login-lock">
              <LockKeyhole className="size-5" aria-hidden="true" />
            </span>
            <h2 className="text-2xl font-semibold text-foreground">Admin login</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              Enter your credentials to access LedgerFlow.
            </p>
          </div>

          <form className="space-y-4" onSubmit={handleSubmit} noValidate>
            <div className="space-y-2">
              <Label htmlFor="username">
                Username <span className="text-destructive">*</span>
              </Label>
              <Input
                id="username"
                name="username"
                autoComplete="username"
                autoFocus
                className="lf-login-input"
                aria-invalid={Boolean(errors.username)}
                aria-describedby={errors.username ? "username-error" : undefined}
                onChange={() =>
                  errors.username && setErrors((e) => ({ ...e, username: undefined }))
                }
              />
              <p
                id="username-error"
                aria-live="polite"
                className="min-h-4 text-xs font-medium text-destructive"
              >
                {errors.username ?? ""}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">
                Password <span className="text-destructive">*</span>
              </Label>
              <div className="relative">
                <Input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  className="lf-login-input pr-11"
                  aria-invalid={Boolean(errors.password)}
                  aria-describedby={errors.password ? "password-error" : undefined}
                  onChange={() =>
                    errors.password && setErrors((e) => ({ ...e, password: undefined }))
                  }
                />
                <button
                  type="button"
                  className="lf-login-eye"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                >
                  {showPassword ? (
                    <EyeOff className="size-4" aria-hidden="true" />
                  ) : (
                    <Eye className="size-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              <p
                id="password-error"
                aria-live="polite"
                className="min-h-4 text-xs font-medium text-destructive"
              >
                {errors.password ?? ""}
              </p>
            </div>
            {formError && (
              <p role="alert" className="text-xs font-medium text-destructive">
                {formError}
              </p>
            )}
            <Button type="submit" size="lg" className="h-11 w-full" disabled={submitting}>
              {submitting ? "Logging in…" : "Log in"}
            </Button>
          </form>
          <p className="lf-login-secure">
            <ShieldCheck className="size-3.5" aria-hidden="true" /> Secure, encrypted session
          </p>
        </div>
      </section>
    </main>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <span className="lf-login-logo">LF</span>
      <div className="leading-tight">
        <p className="text-base font-semibold">LedgerFlow</p>
        <p className="text-[10px] font-medium uppercase tracking-[0.14em] opacity-70">
          Receivables Suite
        </p>
      </div>
    </div>
  );
}
