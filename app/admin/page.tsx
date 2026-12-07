// app/admin/page.tsx
"use client";

import { useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";

interface ImportResult {
  success: boolean;
  totalRowsParsed: number;
  categoriesSynced: number;
  productsImported: number;
  variationsImported: number;
}

export default function AdminDashboardPage(): ReactNode {
  const [adminToken, setAdminToken] = useState<string>("");
  const [csvText, setCsvText] = useState<string>("");
  const [fileName, setFileName] = useState<string>("");
  const [importing, setImporting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const [uploadingImg, setUploadingImg] = useState<boolean>(false);
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setError(null);
    setResult(null);
    const text = await file.text();
    setCsvText(text);
  };

  const handleImportSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setResult(null);

    if (!adminToken.trim()) {
      setError("Please enter your ADMIN_IMPORT_TOKEN.");
      return;
    }
    if (!csvText.trim()) {
      setError("Please select a .csv file or paste CSV content first.");
      return;
    }

    setImporting(true);
    try {
      const res = await fetch("/api/admin/import-csv", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-token": adminToken.trim(),
        },
        body: JSON.stringify({ csvText }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Import failed (${res.status})`);
      }

      setResult(data as ImportResult);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "CSV import failed.");
    } finally {
      setImporting(false);
    }
  };

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadedUrl(null);
    setError(null);

    if (!adminToken.trim()) {
      setError("Please enter your ADMIN_IMPORT_TOKEN before uploading images.");
      return;
    }

    setUploadingImg(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("folder", "products");

      const res = await fetch("/api/media/upload", {
        method: "POST",
        headers: { "x-admin-token": adminToken.trim() },
        body: fd,
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Image upload failed.");
      setUploadedUrl(`${data.url} (${data.sizeKb} KB WebP)`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Image upload failed.");
    } finally {
      setUploadingImg(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#f8f9fa] py-8 sm:py-12">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 space-y-6">
        <div className="bg-white rounded-2xl border border-[#e9ecef] p-6 shadow-xs">
          <p className="text-xs font-bold uppercase tracking-wider text-[#e91e63]">
            Shop &amp; Hope Storefront Engine
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-[#212529]">
            Catalog Bulk CSV Importer &amp; WebP Media Hub
          </h1>
          <p className="mt-1.5 text-sm text-[#6c757d]">
            Upload WooCommerce-compatible CSV catalogs directly into Supabase PostgreSQL and optimize product images to WebP on Cloudflare R2.
          </p>

          <div className="mt-5">
            <label className="block text-xs font-bold uppercase tracking-wider text-[#212529] mb-1.5">
              Admin Token (`ADMIN_IMPORT_TOKEN`)
            </label>
            <input
              type="password"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
              placeholder="Enter secret admin token"
              className="w-full h-11 px-3.5 rounded-xl border border-[#dee2e6] text-sm focus:outline-none focus:border-[#e91e63]"
            />
          </div>
        </div>

        {/* CSV Bulk Importer */}
        <form
          onSubmit={handleImportSubmit}
          className="bg-white rounded-2xl border border-[#e9ecef] p-6 shadow-xs space-y-5"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#e9ecef] pb-3">
            <h2 className="text-lg font-bold text-[#212529]">1. Bulk CSV Product Importer</h2>
            {fileName && (
              <span className="text-xs font-semibold text-[#c2185b] bg-[#fce4ec] px-3 py-1 rounded-full">
                {fileName}
              </span>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#495057] mb-2">
              Select `.csv` file (supports `variable` &amp; `variation` rows, KD prices, categories &amp; image URLs)
            </label>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileChange}
              className="block w-full text-sm text-[#495057] file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:uppercase file:bg-[#212529] file:text-white hover:file:bg-[#e91e63] cursor-pointer"
            />
          </div>

          <button
            type="submit"
            disabled={importing}
            className="h-11 px-6 rounded-xl bg-[#e91e63] hover:bg-[#c2185b] disabled:opacity-50 text-white text-xs font-bold uppercase tracking-wider transition-colors"
          >
            {importing ? "Importing to Supabase..." : "Import CSV to Supabase"}
          </button>

          {error && (
            <div role="alert" className="p-4 rounded-xl bg-[#fff5f5] border border-[#feb2b2] text-sm text-[#c53030]">
              {error}
            </div>
          )}

          {result && (
            <div className="p-4 rounded-xl bg-[#f0fff4] border border-[#9ae6b4] text-sm text-[#22543d] space-y-1">
              <p className="font-bold">Import completed successfully!</p>
              <p>Total CSV rows processed: {result.totalRowsParsed}</p>
              <p>Categories synced: {result.categoriesSynced}</p>
              <p>Parent/Simple products upserted: {result.productsImported}</p>
              <p>Variations upserted: {result.variationsImported}</p>
            </div>
          )}
        </form>

        {/* Direct Image -> WebP -> R2 Uploader */}
        <div className="bg-white rounded-2xl border border-[#e9ecef] p-6 shadow-xs space-y-4">
          <h2 className="text-lg font-bold text-[#212529] border-b border-[#e9ecef] pb-3">
            2. Instant WebP + Cloudflare R2 Image Uploader
          </h2>
          <input
            type="file"
            accept="image/*"
            onChange={handleImageUpload}
            disabled={uploadingImg}
            className="block w-full text-sm text-[#495057] file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:uppercase file:bg-[#212529] file:text-white hover:file:bg-[#e91e63] cursor-pointer"
          />
          {uploadingImg && <p className="text-xs text-[#6c757d]">Compressing to WebP &amp; uploading to R2...</p>}
          {uploadedUrl && (
            <div className="p-3 rounded-xl bg-[#f8f9fa] border border-[#e9ecef] text-xs break-all">
              <span className="font-bold text-[#212529]">CDN URL: </span>
              <span className="text-[#c2185b] font-mono">{uploadedUrl}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}