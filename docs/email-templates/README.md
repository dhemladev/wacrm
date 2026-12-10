# Telesure WACRM email templates

Supabase sends the sign-up, password-reset, magic-link and email-change
emails, and keeps their templates in its dashboard, not in this repo.
To brand them:

1. Supabase → Authentication → **Email Templates**.
2. For each template below, set the **Subject** and paste the HTML file
   into the **Message body** (Source view), then **Save**.

| Supabase template | Subject | File |
|---|---|---|
| Confirm sign up | Confirm your Telesure WACRM account | `confirm-signup.html` |
| Reset password | Reset your Telesure WACRM password | `reset-password.html` |
| Magic link | Your Telesure WACRM sign-in link | `magic-link.html` |
| Change email address | Confirm your new Telesure WACRM email | `change-email.html` |

Also set the sender name to **Telesure WACRM** under Authentication →
Emails → SMTP Settings.

The links use the token-hash form (see `docs/auth-emails.md`), so a
confirmation link works even when opened on another device. They are
built from `{{ .SiteURL }}`, so Authentication → URL Configuration →
Site URL must be `https://wacrm.telesure.in`. The logo is loaded from
`{{ .SiteURL }}/brand/telesure-wordmark.png`, which exists once this
version is deployed.
