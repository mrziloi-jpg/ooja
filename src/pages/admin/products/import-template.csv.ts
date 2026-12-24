import type { APIRoute } from 'astro';
import { templateCsv } from '~/lib/product-import';

// The bulk-import template (columns + one example row). Open it in Google Sheets or Excel and fill one product per row.
export const GET: APIRoute = () =>
  new Response(templateCsv(), {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="tinted-products-template.csv"' },
  });
