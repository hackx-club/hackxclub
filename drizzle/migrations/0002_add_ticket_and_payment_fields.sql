-- Add ticket and payment verification columns to registrations table
ALTER TABLE public.registrations
  ADD COLUMN IF NOT EXISTS ticket_code text,
  ADD COLUMN IF NOT EXISTS team_members text,
  ADD COLUMN IF NOT EXISTS amount integer NOT NULL DEFAULT 499,
  ADD COLUMN IF NOT EXISTS transaction_id text,
  ADD COLUMN IF NOT EXISTS payment_screenshot text,
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'pending_verification';

-- Create index on ticket_code for fast identifiable lookups
CREATE INDEX IF NOT EXISTS idx_registrations_ticket_code ON public.registrations(ticket_code);
CREATE INDEX IF NOT EXISTS idx_registrations_transaction_id ON public.registrations(transaction_id);
