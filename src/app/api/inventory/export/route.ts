import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { getEffectivePermissions } from '@/config/roles.config';
import { inventoryWarehouseFilter, warehouseMatches } from '@/lib/inventoryWarehouse';
import { authenticateRequest } from '@/lib/serverAuth';
import { getSupabaseAdmin } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

// Continue from the last ID even when the database caps a page below our requested size.
async function readAll<T>(load: (after?: string) => PromiseLike<{
  data: T[] | null; error: { message: string } | null;
}>, idOf: (row: T) => string) {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const { data, error } = await load(cursor);
    if (error) throw new Error(error.message);
    if (!data?.length) return rows;
    rows.push(...data);
    cursor = idOf(data[data.length - 1]);
  }
}

const fields = {
  ma_hom: 'Mã hòm', ten_hom: 'Tên hòm', ten_hom_the_hien: 'Tên hiển thị',
  ten_mkt: 'Tên marketing', ten_ky_thuat: 'Tên kỹ thuật', ten_chuan_hoa: 'Tên chuẩn hóa',
  nhom_san_pham: 'Nhóm sản phẩm', nhom_hang_hoa: 'Nhóm hàng hóa', loai_hom: 'Loại hòm',
  loai_san_pham: 'Loại sản phẩm', loai_go: 'Loại gỗ', Mau_sac: 'Màu sắc',
  kich_thuoc: 'Kích thước', Thanh: 'Thành', nap: 'Nắp', be_mat: 'Bề mặt',
  dac_diem: 'Đặc điểm', Muc_dich: 'Mục đích', Ton_giao: 'Tôn giáo', Nguon_goc: 'Nguồn gốc',
  Liet: 'Liệt', Goi_dich_vu: 'Gói dịch vụ', thong_so_khac: 'Thông số khác',
  don_vi_tinh: 'Đơn vị tính', hinh_anh: 'Hình ảnh',
};
type Product = { id: string; is_active: boolean; gia_ban: number | null; gia_ban_1: number | null }
  & Record<keyof typeof fields, string | null>;
type Stock = { 'Mã': string; 'Tên hàng hóa': string; Kho: string; 'Loại hàng': string | null;
  'Số lượng': number | string | null; 'Ghi chú': number | string | null };
type Warehouse = { id: string; ma_kho: string; ten_kho: string };
type Cell = string | number | null;

function addSheet(book: XLSX.WorkBook, name: string, headers: string[], rows: Cell[][], widths: number[]) {
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  sheet['!autofilter'] = { ref: sheet['!ref']! };
  sheet['!cols'] = widths.map(wch => ({ wch }));
  XLSX.utils.book_append_sheet(book, sheet, name);
}

export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (auth.error) return auth.error;
  const { email, app_metadata } = auth.user;
  if (!getEffectivePermissions(email || '', app_metadata.permissions).canViewInventory) {
    return NextResponse.json({ error: 'Bạn không có quyền xem tồn kho.' }, { status: 403 });
  }

  try {
    const db = getSupabaseAdmin();
    const scope = await inventoryWarehouseFilter(db, email || '');
    const warehouses = (await readAll<Warehouse>(after => {
      const q = db.from('dim_kho').select('id, ma_kho, ten_kho').eq('is_active', true).order('id').limit(500);
      return after ? q.gt('id', after) : q;
    }, row => row.id)).filter(row => warehouseMatches(row.ten_kho, scope))
      .sort((a, b) => a.ten_kho.localeCompare(b.ten_kho, 'vi'));

    const [products, stock] = await Promise.all([
      readAll<Product>(after => {
        const columns = ['id', 'gia_ban', 'gia_ban_1', 'is_active', ...Object.keys(fields)].join(',');
        const q = db.from('dim_hom').select(columns).order('id').limit(500);
        return (after ? q.gt('id', after) : q).returns<Product[]>();
      }, row => row.id),
      warehouses.length ? readAll<Stock>(after => {
        const q = db.from('fact_inventory').select('"Mã","Tên hàng hóa","Kho","Loại hàng","Số lượng","Ghi chú"')
          .order('Mã').limit(500);
        if (scope !== null) q.in('Kho', warehouses.map(row => row.id));
        return after ? q.gt('Mã', after) : q;
      }, row => row['Mã']) : [],
    ]);
    products.sort((a, b) => (a.ma_hom || '').localeCompare(b.ma_hom || '', 'vi'));
    const byProduct = new Map(products.map(row => [row.id, { row, qty: 0, avail: 0 }]));
    const byWarehouse = new Map(warehouses.map(row => [row.id, { row, qty: 0, avail: 0 }]));
    const detail: Cell[][] = [];
    for (const record of stock) {
      const warehouse = byWarehouse.get(record.Kho);
      if (!warehouse) continue;
      const product = byProduct.get(record['Tên hàng hóa']);
      const qty = Number(record['Số lượng'] || 0);
      const avail = Number(record['Ghi chú'] || 0);
      if (!Number.isFinite(qty) || !Number.isFinite(avail)) throw new Error('Invalid stock quantity');
      warehouse.qty += qty;
      warehouse.avail += avail;
      if (product) { product.qty += qty; product.avail += avail; }
      detail.push([warehouse.row.ma_kho, warehouse.row.ten_kho, product?.row.ma_hom || record['Tên hàng hóa'],
        product?.row.ten_hom_the_hien || product?.row.ten_hom || '', record['Loại hàng'], qty, avail, record['Mã']]);
    }
    detail.sort((a, b) => String(a[1]).localeCompare(String(b[1]), 'vi') || String(a[2]).localeCompare(String(b[2]), 'vi'));

    const book = XLSX.utils.book_new();
    addSheet(book, 'Tổng hợp theo kho', ['Mã kho', 'Tên kho', 'Số lượng tồn', 'Số lượng khả dụng'],
      Array.from(byWarehouse.values(), ({ row, qty, avail }) => [row.ma_kho, row.ten_kho, qty, avail]), [16, 38, 18, 22]);
    addSheet(book, 'Chi tiết tồn kho', ['Mã kho', 'Tên kho', 'Mã hòm', 'Tên hòm', 'Loại hàng', 'Số lượng tồn', 'Số lượng khả dụng', 'Mã dòng tồn'],
      detail, [16, 38, 18, 54, 18, 18, 22, 40]);
    const keys = Object.keys(fields) as (keyof typeof fields)[];
    addSheet(book, 'Danh mục hòm', [...Object.values(fields), 'Giá vốn (VND)', 'Giá bán (VND)', 'Trạng thái bán', 'Số lượng tồn', 'Số lượng khả dụng'],
      Array.from(byProduct.values(), ({ row, qty, avail }) => [...keys.map(key => row[key]), row.gia_ban, row.gia_ban_1,
        row.is_active === false ? 'Ngừng bán' : 'Đang bán', qty, avail]),
      [...keys.map(key => key.startsWith('ten_') ? 48 : 20), 20, 20, 18, 18, 22]);

    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
    return new NextResponse(XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true }), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="ton-hom-theo-kho-${date}.xlsx"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('Inventory export failed', error);
    return NextResponse.json({ error: 'Không thể xuất đầy đủ dữ liệu tồn kho. Vui lòng thử lại.' }, { status: 503 });
  }
}
