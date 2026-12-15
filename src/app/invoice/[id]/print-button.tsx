'use client';

export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="rounded-md bg-[#1554d6] px-4 py-2 text-sm font-medium text-white hover:bg-[#1248b8]"
    >
      Download PDF
    </button>
  );
}
