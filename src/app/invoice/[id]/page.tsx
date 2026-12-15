import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Image from 'next/image';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { getPlatformAdmin } from '@/lib/platform/admin-auth';
import { amountInWords, stateName } from '@/lib/platform/gst';
import { formatInrPaise } from '@/lib/platform/money';
import { PrintButton } from './print-button';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Invoice', robots: { index: false, follow: false } };

interface Party {
  legal_name?: string | null;
  trade_name?: string | null;
  gstin?: string | null;
  pan?: string | null;
  address?: string | null;
  state_code?: string | null;
  email?: string | null;
  phone?: string | null;
  notes?: string | null;
}
interface Line {
  description: string;
  sac: string;
  quantity: number;
  amount_paise: number;
  payment_method?: string;
  payment_reference?: string | null;
}
interface Invoice {
  id: string;
  number: string;
  issued_at: string;
  seller: Party;
  buyer: Party;
  place_of_supply: string;
  lines: Line[];
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  total_paise: number;
}

/**
 * GST tax invoice. Account members read their own invoices through RLS;
 * Telesure staff can open any invoice. "Download PDF" is the browser's
 * Save as PDF.
 */
export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const supabase = await createClient();
  let { data: invoice } = await supabase.from('invoices').select('*').eq('id', id).maybeSingle();
  if (!invoice && (await getPlatformAdmin())) {
    ({ data: invoice } = await supabaseAdmin().from('invoices').select('*').eq('id', id).maybeSingle());
  }
  if (!invoice) notFound();
  const inv = invoice as Invoice;
  const s = inv.seller;
  const b = inv.buyer;
  const intra = inv.igst_paise === 0;
  const half = (rate: string) => `${rate}%`;

  return (
    <div className="min-h-screen bg-neutral-100 py-8 print:bg-white print:py-0">
      <div className="mx-auto mb-4 flex max-w-[800px] justify-end px-4 print:hidden">
        <PrintButton />
      </div>
      <article className="mx-auto max-w-[800px] bg-white p-10 text-[13px] leading-relaxed text-neutral-900 shadow print:shadow-none">
        <header className="flex items-start justify-between gap-6 border-b border-neutral-300 pb-5">
          <div className="space-y-1">
            <Image src="/brand/telesure-wordmark.png" alt="Telesure" width={150} height={32} />
            <p className="pt-2 font-semibold">{s.legal_name}</p>
            {s.trade_name && <p>{s.trade_name}</p>}
            <p className="whitespace-pre-line text-neutral-600">{s.address}</p>
            <p>GSTIN: <span className="font-mono">{s.gstin}</span>{s.pan ? ` · PAN: ${s.pan}` : ''}</p>
            {(s.email || s.phone) && <p className="text-neutral-600">{[s.email, s.phone].filter(Boolean).join(' · ')}</p>}
          </div>
          <div className="text-right">
            <h1 className="text-xl font-bold tracking-wide">TAX INVOICE</h1>
            <p className="mt-2">Invoice no. <span className="font-mono font-semibold">{inv.number}</span></p>
            <p>Date: {new Date(inv.issued_at).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' })}</p>
            <p>Place of supply: {stateName(inv.place_of_supply)}</p>
          </div>
        </header>

        <section className="grid grid-cols-2 gap-6 border-b border-neutral-300 py-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Billed to</p>
            <p className="mt-1 font-semibold">{b.legal_name}</p>
            {b.address && <p className="whitespace-pre-line text-neutral-600">{b.address}</p>}
            <p>{b.gstin ? <>GSTIN: <span className="font-mono">{b.gstin}</span></> : 'Unregistered (no GSTIN)'}</p>
            {b.state_code && <p className="text-neutral-600">State: {stateName(b.state_code)}</p>}
            {b.email && <p className="text-neutral-600">{b.email}</p>}
          </div>
          <div className="text-right text-neutral-600">
            {inv.lines[0]?.payment_method && <p>Payment: {inv.lines[0].payment_method}</p>}
            {inv.lines[0]?.payment_reference && (
              <p>
                Reference: <span className="font-mono">{inv.lines[0].payment_reference}</span>
              </p>
            )}
          </div>
        </section>

        <table className="mt-5 w-full border-collapse">
          <thead>
            <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-500">
              <th className="py-2 pr-2 font-semibold">#</th>
              <th className="py-2 pr-2 font-semibold">Description</th>
              <th className="py-2 pr-2 font-semibold">SAC</th>
              <th className="py-2 pr-2 text-right font-semibold">Qty</th>
              <th className="py-2 text-right font-semibold">Taxable value</th>
            </tr>
          </thead>
          <tbody>
            {inv.lines.map((l, i) => (
              <tr key={i} className="border-b border-neutral-200 align-top">
                <td className="py-2 pr-2">{i + 1}</td>
                <td className="py-2 pr-2">{l.description}</td>
                <td className="py-2 pr-2 font-mono">{l.sac}</td>
                <td className="py-2 pr-2 text-right">{l.quantity}</td>
                <td className="py-2 text-right">{formatInrPaise(l.amount_paise)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-4 flex justify-end">
          <table className="w-72">
            <tbody>
              <tr>
                <td className="py-1 text-neutral-600">Taxable value</td>
                <td className="py-1 text-right">{formatInrPaise(inv.taxable_paise)}</td>
              </tr>
              {intra ? (
                <>
                  <tr>
                    <td className="py-1 text-neutral-600">CGST @ {half('9')}</td>
                    <td className="py-1 text-right">{formatInrPaise(inv.cgst_paise)}</td>
                  </tr>
                  <tr>
                    <td className="py-1 text-neutral-600">SGST @ {half('9')}</td>
                    <td className="py-1 text-right">{formatInrPaise(inv.sgst_paise)}</td>
                  </tr>
                </>
              ) : (
                <tr>
                  <td className="py-1 text-neutral-600">IGST @ {half('18')}</td>
                  <td className="py-1 text-right">{formatInrPaise(inv.igst_paise)}</td>
                </tr>
              )}
              <tr className="border-t border-neutral-400 font-semibold">
                <td className="py-2">Total</td>
                <td className="py-2 text-right">{formatInrPaise(inv.total_paise)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-right text-neutral-600">{amountInWords(inv.total_paise)}</p>

        <footer className="mt-8 space-y-1 border-t border-neutral-300 pt-4 text-xs text-neutral-500">
          {s.notes && <p className="whitespace-pre-line">{s.notes}</p>}
          <p>Tax is not payable on reverse charge basis. This is a computer-generated invoice and needs no signature.</p>
        </footer>
      </article>
    </div>
  );
}
