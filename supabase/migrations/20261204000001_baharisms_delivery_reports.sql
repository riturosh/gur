-- BahariSMS delivery receipt tracking
ALTER TABLE public.sms_logs
  ADD COLUMN IF NOT EXISTS bahari_message_id UUID,
  ADD COLUMN IF NOT EXISTS delivery_status TEXT,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS failed_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_logs_bahari_message_id
  ON public.sms_logs (bahari_message_id)
  WHERE bahari_message_id IS NOT NULL;
