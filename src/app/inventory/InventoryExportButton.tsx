'use client';

import { useState } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { saveAs } from 'file-saver';

export default function InventoryExportButton() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function download() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/inventory/export', { cache: 'no-store' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || 'Không tải được file Excel. Vui lòng thử lại.');
      }
      const filename = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1];
      saveAs(await response.blob(), filename || 'ton-hom-theo-kho.xlsx');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được file Excel. Vui lòng thử lại.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <button type="button" onClick={download} disabled={loading}
        title="Xuất tồn hòm của tất cả kho được phép xem"
        className="inline-flex items-center gap-2 rounded-lg bg-[#1B2A4A] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#2d4a7a] disabled:opacity-60">
        {loading ? <LoaderCircle size={16} className="animate-spin" /> : <Download size={16} />}
        {loading ? 'Đang xuất…' : 'Tải Excel theo kho'}
      </button>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
