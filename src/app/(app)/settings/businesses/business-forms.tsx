"use client";

import { useEffect, useState, type ChangeEvent } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Result, SmtpFields, useSettingsForm } from "../forms";
import { createBusinessAction, saveBusinessDetails } from "./actions";

// "Add business" (everything a business needs, in one form) and the
// "Business details" card of the current business.

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 border-t border-slate-100 pt-6 first:border-t-0 first:pt-0">
      <div>
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {hint ? <p className="mt-0.5 text-sm text-slate-500">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

function TimeZoneSelect({ id, value, zones }: { id: string; value: string; zones: string[] }) {
  return (
    <Select id={id} name="timeZone" defaultValue={value}>
      {zones.map((zone) => (
        <option key={zone} value={zone}>
          {zone.replace(/_/g, " ")}
        </option>
      ))}
    </Select>
  );
}

/** Logo picker with a preview of the chosen (or current) image. */
function LogoField({ error, currentUrl }: { error?: string[]; currentUrl?: string | null }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [remove, setRemove] = useState(false);
  // Free the previous preview image.
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);
  function chosen(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setPreview(file ? URL.createObjectURL(file) : null);
    if (file) setRemove(false);
  }
  const shown = preview ?? (remove ? null : currentUrl);
  return (
    <Field label="Logo" htmlFor="business-logo" error={error} hint="PNG, JPEG, GIF or WebP, up to 2 MB. Optional.">
      <div className="flex items-center gap-4">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-slate-50">
          {shown ? (
            // eslint-disable-next-line @next/next/no-img-element -- local upload preview / own image route
            <img src={shown} alt="" className="h-full w-full object-contain" />
          ) : (
            <span className="text-xs text-slate-400">None</span>
          )}
        </span>
        <div className="min-w-0 space-y-1">
          <input
            id="business-logo"
            name="logo"
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            onChange={chosen}
            className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-200"
          />
          {currentUrl && !preview ? (
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                name="removeLogo"
                checked={remove}
                onChange={(e) => setRemove(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
              />
              Remove the logo
            </label>
          ) : null}
        </div>
      </div>
    </Field>
  );
}

// ---------------------------------------------------------------------------
// Add business
// ---------------------------------------------------------------------------

export function NewBusinessForm({
  zones,
  defaultTimeZone,
  showCancel = true,
}: {
  zones: string[];
  defaultTimeZone: string;
  /** false on the first-business screen, where there is nowhere to go back to. */
  showCancel?: boolean;
}) {
  const { state, pending, onSubmit, errors } = useSettingsForm(createBusinessAction);

  return (
    <form onSubmit={onSubmit} className="space-y-6" autoComplete="off">
      <Section title="Business" hint="You can change all of this later in Settings.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Business name" htmlFor="business-name" error={errors.name}>
            <Input id="business-name" name="name" required maxLength={100} placeholder="Zextons" autoFocus />
          </Field>
          <Field label="Website" htmlFor="business-website" error={errors.website} hint="Optional.">
            <Input id="business-website" name="website" inputMode="url" spellCheck={false} placeholder="https://zextons.co.uk" />
          </Field>
          <Field label="Time zone" htmlFor="business-tz" error={errors.timeZone} hint="Used when you schedule emails.">
            <TimeZoneSelect id="business-tz" value={defaultTimeZone} zones={zones} />
          </Field>
          <LogoField error={errors.logo} />
        </div>
      </Section>

      <Section title="Sender" hint="Shown to people who get your emails.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="From name" htmlFor="from-name" error={errors.fromName} hint="Leave empty to use the business name.">
            <Input id="from-name" name="fromName" maxLength={100} placeholder="Zextons" />
          </Field>
          <Field label="From email" htmlFor="from-email" error={errors.fromEmail}>
            <Input id="from-email" name="fromEmail" type="email" required placeholder="hello@zextons.co.uk" />
          </Field>
          <Field
            label="Reply-to email"
            htmlFor="reply-to"
            error={errors.replyTo}
            hint="Where replies go. Leave empty to use the From email."
            className="sm:col-span-2"
          >
            <Input id="reply-to" name="replyTo" type="email" placeholder="Same as From email" />
          </Field>
          <Field
            label="Postal address"
            htmlFor="company-address"
            error={errors.companyAddress}
            hint="Shown in every email footer - required by law."
            className="sm:col-span-2"
          >
            <Textarea id="company-address" name="companyAddress" rows={2} required placeholder="Zextons Limited, street, town, postcode" />
          </Field>
          <div className="sm:col-span-2">
            <label className="flex items-start gap-3 text-sm text-slate-900">
              <input
                type="checkbox"
                name="unsubscribeFooter"
                defaultChecked
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
              />
              <span>
                <span className="font-medium">Add an unsubscribe footer</span>
                <span className="block text-slate-500">Turn this off if your templates have their own unsubscribe link.</span>
              </span>
            </label>
          </div>
        </div>
      </Section>

      <Section
        title="Email sending"
        hint="The email provider this business sends through. You can set this up now or later - nothing is sent until it's done."
      >
        <SmtpFields initial={{ host: "", port: 587, secure: false, user: "", hasPassword: false }} errors={errors} />
      </Section>

      <Section title="Sending limits">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Emails per day"
            htmlFor="daily-send-limit"
            error={errors.dailySendLimit}
            hint="Leave empty for no limit. Above the limit, the rest wait for the next day."
          >
            <Input id="daily-send-limit" name="dailySendLimit" inputMode="numeric" placeholder="No limit" />
          </Field>
          <Field
            label="Emails per minute"
            htmlFor="send-rate"
            error={errors.sendRatePerMinute}
            hint="How fast emails go out. Check your email provider's limit."
          >
            <Input id="send-rate" name="sendRatePerMinute" inputMode="numeric" defaultValue="300" required />
          </Field>
        </div>
      </Section>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-slate-100 pt-6">
        <Button type="submit" disabled={pending}>
          {pending ? "Adding..." : "Add business"}
        </Button>
        {showCancel ? (
          <ButtonLink href="/settings" variant="secondary">
            Cancel
          </ButtonLink>
        ) : null}
        <Result state={state} pending={pending} />
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Business details (current business)
// ---------------------------------------------------------------------------

export function BusinessDetailsForm({
  initial,
  zones,
}: {
  initial: { name: string; website: string | null; timeZone: string; logoUrl: string | null };
  zones: string[];
}) {
  const { state, pending, onSubmit, errors } = useSettingsForm(saveBusinessDetails);
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {/* Re-mount after a save so the logo field shows what is now stored. */}
      <div key={state.savedAt ?? 0} className="grid gap-4 sm:grid-cols-2">
        <Field label="Business name" htmlFor="details-name" error={errors.name}>
          <Input id="details-name" name="name" defaultValue={initial.name} required maxLength={100} />
        </Field>
        <Field label="Website" htmlFor="details-website" error={errors.website} hint="Optional.">
          <Input
            id="details-website"
            name="website"
            inputMode="url"
            spellCheck={false}
            defaultValue={initial.website ?? ""}
            placeholder="https://yourdomain.com"
          />
        </Field>
        <Field label="Time zone" htmlFor="details-tz" error={errors.timeZone} hint="Used when you schedule emails.">
          <TimeZoneSelect id="details-tz" value={initial.timeZone} zones={zones} />
        </Field>
        <LogoField error={errors.logo} currentUrl={initial.logoUrl} />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving..." : "Save"}
        </Button>
        <Result state={state} pending={pending} />
      </div>
    </form>
  );
}
