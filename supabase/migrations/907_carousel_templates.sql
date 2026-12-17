-- ============================================================
-- 907: media-card carousel templates (fork-only migration)
--
--   message_templates.carousel_cards
--       2–10 cards, each { header_type: image|video, media_url,
--       header_handle?, body_text?, body_examples?, buttons[] }.
--       NULL for ordinary templates. "Sync from Meta" never writes it
--       for an existing row, so the media links kept here (needed on
--       every send) survive a sync.
--
-- Saving a carousel needs the plan's `carousel` feature; that check is
-- in the template routes (templates are created server-side only).
-- ============================================================

ALTER TABLE public.message_templates
  ADD COLUMN IF NOT EXISTS carousel_cards JSONB
  CHECK (
    carousel_cards IS NULL
    OR (jsonb_typeof(carousel_cards) = 'array'
        AND jsonb_array_length(carousel_cards) BETWEEN 2 AND 10)
  );
