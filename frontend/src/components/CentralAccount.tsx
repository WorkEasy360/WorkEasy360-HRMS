"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AuthShell } from "@/components/AuthShell";
import { workeasy360SignInUrl } from "@/lib/api";
import type { AppConfig } from "@/lib/use-app-config";
import { continueWithWorkeasy360, openWorkeasy360Page } from "@/lib/workeasy360-app";

/** A link that, in the app, runs through the system browser (workeasy360-app.ts). */
function CentralLink({ href, onApp, children }: { href: string; onApp: () => void; children: React.ReactNode }) {
  return (
    <a
      href={href}
      className="c-link font-semibold"
      onClick={(e) => {
        e.preventDefault();
        onApp();
      }}
    >
      {children}
    </a>
  );
}

/**
 * Sign-up, sign-in and passwords are WorkEasy360's alone (WORKEASY360_SSO_ONLY=true): HRMS's own
 * /register, /forgot-password and /reset-password pages show this instead of their forms.
 */
export function isCentralOnly(config: AppConfig | null): boolean {
  return config?.passwordSignIn === false;
}

/** /register: straight on to WorkEasy360's sign-up when it is configured. */
export function CentralSignUp({ config }: { config: AppConfig }) {
  const signupUrl = config.workeasy360?.signupUrl ?? "";
  useEffect(() => {
    // Straight on to WorkEasy360's sign-up (in the app: the system browser).
    if (signupUrl) openWorkeasy360Page(signupUrl);
  }, [signupUrl]);
  return (
    <AuthShell title="Create your WorkEasy360 account" subtitle="HRMS uses your WorkEasy360 account: there is no separate HRMS sign-up.">
      <div className="space-y-4 text-sm text-body">
        <p>
          Sign up once with WorkEasy360, start a free trial or buy HRMS, then open it from WorkEasy360. You&apos;ll arrive signed in.
        </p>
        <CentralLink
          href={signupUrl || workeasy360SignInUrl("/dashboard")}
          onApp={() => (signupUrl ? openWorkeasy360Page(signupUrl) : void continueWithWorkeasy360("/dashboard"))}
        >
          {signupUrl ? "Continue to WorkEasy360 sign-up" : "Continue with WorkEasy360"}
        </CentralLink>
        <p>
          Already have an account?{" "}
          <Link href="/login" className="c-link">
            Sign in
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}

/** /forgot-password and /reset-password: the password lives in WorkEasy360. */
export function CentralPassword() {
  return (
    <AuthShell title="Your password is managed by WorkEasy360" subtitle="HRMS has no password of its own.">
      <div className="space-y-4 text-sm text-body">
        <p>
          To reset it, choose <strong>Continue with WorkEasy360</strong> and use &ldquo;Forgot password&rdquo; on the WorkEasy360 sign-in page.
        </p>
        <CentralLink href={workeasy360SignInUrl("/dashboard")} onApp={() => void continueWithWorkeasy360("/dashboard")}>
          Continue with WorkEasy360
        </CentralLink>
      </div>
    </AuthShell>
  );
}
