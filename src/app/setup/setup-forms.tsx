"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { Button, SubmitButton } from "@/components/ui/button";
import { Alert, Field, Input } from "@/components/ui/form";
import { connectDatabase, createAdmin, type SetupFormState } from "./actions";
import { PasswordInput } from "@/components/ui/password-input";

export function ConnectForm({ initialError }: { initialError?: string }) {
  const [state, action] = useActionState<SetupFormState, FormData>(connectDatabase, {
    error: initialError ? `Could not connect with the saved connection string: ${initialError}` : undefined,
  });
  return (
    <form action={action} className="space-y-4">
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <Field
        label="MongoDB connection string"
        htmlFor="uri"
        error={state.fieldErrors?.uri}
        hint={
          <>
            In MongoDB Atlas: <strong>Connect → Drivers</strong>, copy the string and replace{" "}
            <code className="font-mono">&lt;db_password&gt;</code> with your database user&apos;s password.
          </>
        }
      >
        <Input
          id="uri"
          name="uri"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="mongodb+srv://user:password@cluster0.xxxxx.mongodb.net/marketing"
          className="font-mono"
        />
      </Field>
      <SubmitButton className="w-full" pendingText="Connecting...">
        Connect
      </SubmitButton>
    </form>
  );
}

export function AccountForm() {
  const [state, action, pending] = useActionState<SetupFormState, FormData>(createAdmin, {});
  // Submitted through a transition, not <form action>: React would clear what was typed after an error.
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(() => action(formData));
  }
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <Field label="Business name" htmlFor="businessName" error={state.fieldErrors?.businessName}>
        <Input id="businessName" name="businessName" autoComplete="organization" required autoFocus maxLength={100} />
      </Field>
      <Field label="Your email" htmlFor="email" error={state.fieldErrors?.email}>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field label="Password" htmlFor="password" error={state.fieldErrors?.password}>
        <PasswordInput id="password" name="password" autoComplete="new-password" required />
      </Field>
      <Field label="Confirm password" htmlFor="confirm" error={state.fieldErrors?.confirm}>
        <PasswordInput id="confirm" name="confirm" autoComplete="new-password" required />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Creating account..." : "Create account"}
      </Button>
    </form>
  );
}
