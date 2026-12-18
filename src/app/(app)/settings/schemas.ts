import { z } from "zod";
import { isValidTimeZone } from "@/lib/schedule";
import { isValidEmail, normalizeEmail } from "@/lib/utils";

// Form rules shared by the Settings cards and the "Add business" form.

export const email = (message = "Enter a valid email address") =>
  z.string().trim().refine(isValidEmail, message).transform(normalizeEmail);

export const smtpSchema = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => v === "" || /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(v), "Enter a host name like smtp.example.com"),
  port: z
    .string()
    .trim()
    .refine((v) => /^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535, "Port must be a number from 1 to 65535")
    .transform(Number),
  secure: z.enum(["true", "false"], "Choose an encryption type").transform((v) => v === "true"),
  user: z.string().trim().max(320, "Username is too long"),
  pass: z.string().max(1000, "Password is too long"),
});

/** Most emails a minute the form accepts (50 a second). */
export const MAX_SEND_RATE_PER_MINUTE = 3000;

export const limitsSchema = z.object({
  // Empty or 0 = no daily limit.
  dailySendLimit: z
    .string()
    .trim()
    .refine((v) => v === "" || /^\d{1,9}$/.test(v), "Enter a whole number, or leave it empty for no limit")
    .transform((v) => (v === "" ? 0 : Number(v))),
  // Asked per minute (easier to read), stored per second for the sender.
  sendRatePerMinute: z
    .string()
    .trim()
    .refine(
      (v) => /^\d{1,4}$/.test(v) && Number(v) >= 1 && Number(v) <= MAX_SEND_RATE_PER_MINUTE,
      `Enter a number from 1 to ${MAX_SEND_RATE_PER_MINUTE.toLocaleString("en-GB")}`,
    )
    .transform(Number),
}).transform(({ sendRatePerMinute, ...rest }) => ({ ...rest, sendRatePerSecond: sendRatePerMinute / 60 }));

/** A website: empty, or an http(s) address ("zextons.co.uk" gets https:// added). */
export const websiteSchema = z
  .string()
  .trim()
  .max(300, "Keep the address under 300 characters")
  .transform((v) => (v && !/^https?:\/\//i.test(v) ? `https://${v}` : v))
  .refine((v) => {
    if (!v) return true;
    try {
      const url = new URL(v);
      return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.includes(".");
    } catch {
      return false;
    }
  }, "Enter a website like https://yourdomain.com, or leave it empty")
  .transform((v) => (v ? v.replace(/\/+$/, "") : null));

/** The details that say who a business is (Settings > Business details, and "Add business"). */
export const businessDetailsSchema = z.object({
  name: z.string().trim().min(1, "Enter the business name").max(100, "Keep the name under 100 characters"),
  website: websiteSchema,
  timeZone: z.string().trim().refine(isValidTimeZone, "Choose a time zone"),
});

/** Sender of a business's emails. */
export const businessSenderSchema = z.object({
  // Empty = the business name.
  fromName: z.string().trim().max(100, "Keep the name under 100 characters"),
  fromEmail: email("Enter the email address you send from"),
  // Empty = replies go to the From email.
  replyTo: z.union([z.literal(""), email("Enter a valid reply-to address, or leave it empty")]),
  companyAddress: z.string().trim().min(1, "Enter the postal address - it is required in every email").max(500, "Keep the address under 500 characters"),
  // Checkbox: present ("on") when ticked, missing when not.
  unsubscribeFooter: z.string().optional().transform((v) => v === "on"),
});
