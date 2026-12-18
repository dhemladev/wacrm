-- ============================================================
-- 913: Marketing Messages API for WhatsApp (fork-only)
--
-- Meta stops marketing templates on the Cloud API /messages endpoint
-- on 13 Oct 2027. WACRM now sends MARKETING templates to
-- /marketing_messages (falling back to the Cloud API while a business
-- has not accepted the terms).
--
--   messages.send_path            the route Meta reports for a sent
--                                 marketing template: 'mm_api' when the
--                                 status webhook says marketing_lite,
--                                 'cloud' when it says marketing.
--   whatsapp_config.mm_api_status the WABA's onboarding status, cached
--                                 (ELIGIBLE / ONBOARDED / ...), with
--                                 when it was last read.
-- ============================================================

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS send_path TEXT CHECK (send_path IN ('cloud', 'mm_api'));

ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS mm_api_status TEXT CHECK (length(mm_api_status) <= 40),
  ADD COLUMN IF NOT EXISTS mm_api_checked_at TIMESTAMPTZ;
