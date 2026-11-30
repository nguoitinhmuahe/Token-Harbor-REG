"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Package, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  Empty,
  Input,
  Label,
  Modal,
  TableWrap,
  Td,
  Textarea,
  Th,
} from "@/components/ui";
import { useToast } from "@/components/toast";
import { formatVnd } from "@/lib/vnd";

export interface ProductRow {
  id: string;
  slug: string;
  name: string;
  category: string;
  credits: number;
  price_vnd: number;
  list_price_vnd: number | null;
  badge: string | null;
  blurb: string;
  features: string[];
  is_active: boolean;
  sort: number;
  created_at: string;
}

type Payload = Record<string, unknown>;
type Target = ProductRow | "new";

const SLUG_RE = /^[a-z0-9-]{2,40}$/;
const MAX_NAME = 80;
const MAX_CATEGORY = 40;
const MAX_BADGE = 40;
const MAX_BLURB = 300;
const MAX_FEATURES = 8;
const MAX_FEATURE_LEN = 60;
const MAX_SORT = 100_000;

function readError(payload: Payload | null, fallback: string): string {
  const value = payload?.error;
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

async function send(
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  body?: Payload,
): Promise<Payload> {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  let payload: Payload | null = null;
  try {
    const raw: unknown = await res.json();
    if (typeof raw === "object" && raw !== null) payload = raw as Payload;
  } catch {
    payload = null;
  }

  if (!res.ok || payload?.ok !== true) {
    throw new Error(readError(payload, `Request failed (${res.status}).`));
  }
  return payload;
}

function discountOf(list: number | null, price: number): number | null {
  if (list === null || list <= price) return null;
  return Math.round(((list - price) / list) * 100);
}

export function ProductTable({
  products,
  total,
}: {
  products: ProductRow[];
  total: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [target, setTarget] = useState<Target | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProductRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await send("DELETE", `/api/admin/products/${deleteTarget.id}`);
      toast(`Deleted product ${deleteTarget.slug}.`);
      setDeleteTarget(null);
      router.refresh();
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete the product.",
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-semibold tracking-tight">Catalogue</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            {total === 0
              ? "No products yet."
              : `${total.toLocaleString("en-US")} pack${total === 1 ? "" : "s"} · priced in VND`}
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={() => setTarget("new")}>
          <Plus size={14} />
          New product
        </Button>
      </div>

      {products.length === 0 ? (
        <Empty
          title="No products on this page"
          hint="Add a pack with its credit value, price and feature list."
          action={
            <Button size="sm" variant="primary" onClick={() => setTarget("new")}>
              <Plus size={14} />
              New product
            </Button>
          }
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Pack</Th>
              <Th>Category</Th>
              <Th className="text-right">Credits</Th>
              <Th className="text-right">Price</Th>
              <Th className="text-right">Discount</Th>
              <Th>Badge</Th>
              <Th>Active</Th>
              <Th className="text-right">Sort</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {products.map((product) => {
              const discount = discountOf(
                product.list_price_vnd,
                product.price_vnd,
              );
              return (
                <tr key={product.id} className="hover:bg-panel-2/40">
                  <Td>
                    <div className="max-w-56 truncate font-medium text-fg">
                      {product.name}
                    </div>
                    <code className="font-mono text-[10.5px] text-dim">
                      {product.slug}
                    </code>
                  </Td>
                  <Td className="text-[11.5px] text-muted">{product.category}</Td>
                  <Td className="num text-right text-[11.5px]">
                    {product.credits.toLocaleString("en-US")}
                  </Td>
                  <Td className="num whitespace-nowrap text-right text-[11.5px]">
                    {product.list_price_vnd !== null && (
                      <span className="mr-1.5 text-dim line-through">
                        {formatVnd(product.list_price_vnd)}
                      </span>
                    )}
                    <span className="text-fg">{formatVnd(product.price_vnd)}</span>
                  </Td>
                  <Td className="text-right">
                    {discount === null ? (
                      <span className="text-dim">—</span>
                    ) : (
                      <Badge tone="mint">-{discount}%</Badge>
                    )}
                  </Td>
                  <Td>
                    {product.badge ? (
                      <Badge tone="violet">{product.badge}</Badge>
                    ) : (
                      <span className="text-dim">—</span>
                    )}
                  </Td>
                  <Td>
                    <Badge tone={product.is_active ? "ok" : "neutral"}>
                      {product.is_active ? "active" : "off"}
                    </Badge>
                  </Td>
                  <Td className="num text-right text-[11.5px] text-dim">
                    {product.sort}
                  </Td>
                  <Td className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Edit ${product.name}`}
                        onClick={() => setTarget(product)}
                      >
                        <Pencil size={14} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete ${product.name}`}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(product);
                        }}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}

      {target !== null && (
        <ProductEditor
          key={target === "new" ? "new" : target.id}
          product={target === "new" ? null : target}
          onClose={() => setTarget(null)}
          onSaved={() => {
            setTarget(null);
            router.refresh();
          }}
        />
      )}

      <Modal
        open={deleteTarget !== null}
        title="Delete product"
        onClose={() => {
          if (deleting) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        width="sm"
      >
        {deleteTarget && (
          <div className="space-y-3">
            <p className="text-[12.5px] text-muted">
              Delete pack{" "}
              <span className="font-medium text-fg">{deleteTarget.name}</span>?
              This is final — deactivate it instead to keep its history.
            </p>

            {deleteError && (
              <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
                {deleteError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="danger"
                loading={deleting}
                onClick={() => void confirmDelete()}
              >
                <Trash2 size={14} />
                Delete pack
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </Card>
  );
}

function ProductEditor({
  product,
  onClose,
  onSaved,
}: {
  product: ProductRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [slug, setSlug] = useState(product?.slug ?? "");
  const [name, setName] = useState(product?.name ?? "");
  const [category, setCategory] = useState(product?.category ?? "credits");
  const [credits, setCredits] = useState(String(product?.credits ?? 1_000_000));
  const [price, setPrice] = useState(String(product?.price_vnd ?? 100000));
  const [listPrice, setListPrice] = useState(
    product?.list_price_vnd != null ? String(product.list_price_vnd) : "",
  );
  const [badge, setBadge] = useState(product?.badge ?? "");
  const [blurb, setBlurb] = useState(product?.blurb ?? "");
  const [features, setFeatures] = useState((product?.features ?? []).join("\n"));
  const [sort, setSort] = useState(String(product?.sort ?? 100));
  const [active, setActive] = useState(product?.is_active ?? true);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const trimmedSlug = slug.trim().toLowerCase();
    if (!SLUG_RE.test(trimmedSlug)) {
      setFormError("Slug must be 2-40 characters of a-z, 0-9 or hyphen.");
      return;
    }

    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > MAX_NAME) {
      setFormError(`Name is required (1-${MAX_NAME} characters).`);
      return;
    }

    const parsedCredits = Number(credits);
    if (!Number.isSafeInteger(parsedCredits) || parsedCredits <= 0) {
      setFormError("Credits must be a positive whole number.");
      return;
    }

    const parsedPrice = Number(price);
    if (!Number.isSafeInteger(parsedPrice) || parsedPrice <= 0) {
      setFormError("Price must be a positive whole number of VND.");
      return;
    }

    let parsedList: number | null = null;
    if (listPrice.trim() !== "") {
      parsedList = Number(listPrice);
      if (!Number.isSafeInteger(parsedList) || parsedList <= parsedPrice) {
        setFormError("List price must be a whole number greater than the price.");
        return;
      }
    }

    const featureList: string[] = [];
    for (const line of features.split(/\r?\n/)) {
      const text = line.trim().slice(0, MAX_FEATURE_LEN);
      if (text.length > 0) featureList.push(text);
    }
    if (featureList.length > MAX_FEATURES) {
      setFormError(`Keep the feature list to at most ${MAX_FEATURES} lines.`);
      return;
    }

    const parsedSort = Number(sort);
    if (!Number.isInteger(parsedSort) || parsedSort < 0 || parsedSort > MAX_SORT) {
      setFormError(
        `Sort must be a whole number from 0 to ${MAX_SORT.toLocaleString("en-US")}.`,
      );
      return;
    }

    const body = {
      slug: trimmedSlug,
      name: trimmedName,
      category: category.trim().slice(0, MAX_CATEGORY) || "credits",
      credits: parsedCredits,
      price_vnd: parsedPrice,
      list_price_vnd: parsedList,
      badge: badge.trim().slice(0, MAX_BADGE) || null,
      blurb: blurb.trim().slice(0, MAX_BLURB),
      features: featureList,
      sort: parsedSort,
      is_active: active,
    };

    setSaving(true);
    try {
      if (product) {
        await send("PATCH", `/api/admin/products/${product.id}`, body);
        toast(`Saved product ${trimmedSlug}.`);
      } else {
        await send("POST", "/api/admin/products", body);
        toast(`Created product ${trimmedSlug}.`);
      }
      onSaved();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Could not save the product.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={product ? `Edit ${product.name}` : "New product"}
      onClose={() => {
        if (!saving) onClose();
      }}
      width="lg"
    >
      <form onSubmit={(event) => void submit(event)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="product-slug">slug</Label>
            <Input
              id="product-slug"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              placeholder="starter-pack"
              spellCheck={false}
              className="font-mono text-[12px]"
              maxLength={40}
            />
            <p className="mt-1 text-[11px] text-dim">
              Lowercase a-z, 0-9 and hyphens. Stored lowercase.
            </p>
          </div>
          <div>
            <Label htmlFor="product-name">name</Label>
            <Input
              id="product-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Starter pack"
              maxLength={MAX_NAME}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="product-category">category</Label>
            <Input
              id="product-category"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              placeholder="credits"
              maxLength={MAX_CATEGORY}
            />
          </div>
          <div>
            <Label htmlFor="product-badge">badge</Label>
            <Input
              id="product-badge"
              value={badge}
              onChange={(event) => setBadge(event.target.value)}
              placeholder="Best value"
              maxLength={MAX_BADGE}
            />
            <p className="mt-1 text-[11px] text-dim">
              Optional corner label. Empty hides it.
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <Label htmlFor="product-credits">credits</Label>
            <Input
              id="product-credits"
              value={credits}
              onChange={(event) => setCredits(event.target.value)}
              inputMode="numeric"
            />
          </div>
          <div>
            <Label htmlFor="product-price">price (VND)</Label>
            <Input
              id="product-price"
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              inputMode="numeric"
            />
          </div>
          <div>
            <Label htmlFor="product-list-price">list price</Label>
            <Input
              id="product-list-price"
              value={listPrice}
              onChange={(event) => setListPrice(event.target.value)}
              placeholder="optional"
              inputMode="numeric"
            />
          </div>
          <div>
            <Label htmlFor="product-sort">sort</Label>
            <Input
              id="product-sort"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
              inputMode="numeric"
            />
          </div>
        </div>

        {listPrice.trim() !== "" && Number(listPrice) > Number(price) && (
          <p className="num text-[11.5px] text-mint">
            {discountOf(Number(listPrice), Number(price))}% off shown on the shop
            card.
          </p>
        )}

        <div>
          <Label htmlFor="product-blurb">blurb</Label>
          <Textarea
            id="product-blurb"
            value={blurb}
            onChange={(event) => setBlurb(event.target.value)}
            placeholder="One line describing who the pack is for."
            rows={2}
            maxLength={MAX_BLURB}
          />
        </div>

        <div>
          <Label htmlFor="product-features">features</Label>
          <Textarea
            id="product-features"
            value={features}
            onChange={(event) => setFeatures(event.target.value)}
            placeholder={"60M credits\nmọi model\ngiới hạn cao nhất"}
            rows={4}
            spellCheck={false}
          />
          <p className="mt-1 text-[11px] text-dim">
            One feature per line, up to {MAX_FEATURES}.
          </p>
        </div>

        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          <input
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
            className="size-4 rounded border-line bg-ink accent-mint"
          />
          Active — listed in the shop. Unchecking hides the pack without losing
          its history.
        </label>

        {formError && (
          <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
            {formError}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" loading={saving}>
            {!saving && <Package size={14} />}
            {product ? "Save product" : "Create product"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
