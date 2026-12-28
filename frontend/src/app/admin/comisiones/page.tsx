'use client'

import { Fragment, useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronRight, ExternalLink, Printer } from 'lucide-react'
import { useApiKey } from '@/hooks/useAuth'

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000/api/v1'
const TZ = 'America/Argentina/Buenos_Aires'
const MEDIOS_PAGO = ['Transferencia', 'Efectivo', 'Mercado Pago']

function apiFetch(path: string, apiKey: string, options?: RequestInit) {
  return fetch(`${API}${path}`, {
    ...options,
    headers: { 'X-Admin-API-Key': apiKey, 'Content-Type': 'application/json', ...(options?.headers ?? {}) },
  })
}

async function errorDe(res: Response): Promise<string> {
  try {
    const body = await res.json()
    return typeof body.detail === 'string' ? body.detail : 'No se pudo completar la operación.'
  } catch {
    return 'No se pudo completar la operación.'
  }
}

interface ComisionRow {
  id: number
  canal: 'mayorista' | 'minorista'
  vendedor_id: number
  vendedor_nombre: string | null
  pedido_id: number | null
  sale_id: number | null
  venta_id: number | null
  cliente_nombre: string | null
  base: number
  tasa: number
  monto: number
  estado: string
  liquidacion_id: number | null
  created_at: string | null
  semana_desde: string | null
}

interface VentaItem {
  id: number
  product_name: string | null
  color: string | null
  quantity: number
  delivered_quantity: number
  delivered: boolean
  paid: boolean
  unit_price: number | string
  total_price: number | string
}

interface VendedorOpcion {
  id: number
  nombre: string
}

interface VentaPendiente {
  sale_id: number
  cliente_nombre: string | null
  total: number
  vendedor_id: number | null
  vendedor_nombre: string | null
}

interface SemanaInfo {
  semana_desde: string
  semana_hasta: string
  cerrada: boolean
  en_curso: boolean
  pendiente_total: number
  pendiente_cantidad: number
  liquidado_total: number
}

interface VendedorSemana {
  vendedor_id: number
  vendedor_nombre: string | null
  cantidad: number
  total_mayorista: number
  total_minorista: number
  total: number
  comisiones: ComisionRow[]
}

interface Liquidacion {
  id: number
  vendedor_id: number
  vendedor_nombre: string | null
  semana_desde: string
  semana_hasta: string
  fecha_pago: string
  total: number
  medio_pago: string | null
  notas: string | null
  estado: 'confirmada' | 'anulada'
  expense_id: number | null
  historica: boolean
  cantidad: number
  comisiones?: ComisionRow[]
}

interface ResumenSemana {
  semana_desde: string
  semana_hasta: string
  cerrada: boolean
  en_curso: boolean
  vendedores: VendedorSemana[]
  total_pendiente: number
  liquidaciones: Liquidacion[]
  total_liquidado: number
}

const CANAL_LABEL: Record<string, string> = { mayorista: 'Mayorista', minorista: 'Minorista' }
const CANAL_COLOR: Record<string, string> = {
  mayorista: 'bg-indigo-100 text-indigo-700',
  minorista: 'bg-teal-100 text-teal-700',
}

const pesos = (n: number) => {
  const decimales = Number.isInteger(n) ? 0 : 2
  return `$${n.toLocaleString('es-AR', { minimumFractionDigits: decimales, maximumFractionDigits: decimales })}`
}

/** 'YYYY-MM-DD' -> 'dd/mm' (o 'dd/mm/yyyy'), sin pasar por Date para no correr el día por zona horaria. */
function fechaCorta(iso: string, conAnio = false) {
  const [y, m, d] = iso.split('-')
  return conAnio ? `${d}/${m}/${y}` : `${d}/${m}`
}

/** created_at viene en UTC sin zona. */
function fechaHoraAr(isoUtc: string | null) {
  if (!isoUtc) return '—'
  return new Date(`${isoUtc}Z`).toLocaleString('es-AR', {
    timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

function hoyAr() {
  return new Date().toLocaleDateString('en-CA', { timeZone: TZ })
}

/** Último domingo ya terminado (hora Argentina). */
function ultimoDomingoCerrado() {
  const hoy = hoyAr()
  const [y, m, d] = hoy.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return sumarDias(hoy, -(dow === 0 ? 7 : dow))
}

function esDomingo(iso: string) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0
}

function sumarDias(iso: string, dias: number) {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + dias))
  return dt.toISOString().slice(0, 10)
}

function rangoSemana(s: { semana_desde: string; semana_hasta: string }) {
  return `${fechaCorta(s.semana_desde)} al ${fechaCorta(s.semana_hasta, true)}`
}

function esc(texto: string) {
  return texto.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!))
}

function imprimirLiquidacion(l: Liquidacion) {
  const w = window.open('', '_blank', 'width=720,height=900')
  if (!w) return
  const filas = (l.comisiones ?? []).map(c => `
    <tr>
      <td>${CANAL_LABEL[c.canal]}</td>
      <td>${esc(c.cliente_nombre ?? '—')}</td>
      <td>${fechaHoraAr(c.created_at)}</td>
      <td class="r">${pesos(c.base)}</td>
      <td class="r">${(c.tasa * 100).toFixed(1)}%</td>
      <td class="r">${pesos(c.monto)}</td>
    </tr>`).join('')
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Liquidación #${l.id}</title>
    <style>
      body{font-family:system-ui,sans-serif;color:#111;padding:24px;font-size:13px}
      h1{font-size:18px;margin:0 0 4px} p{margin:2px 0;color:#444}
      table{width:100%;border-collapse:collapse;margin-top:16px}
      th,td{border-bottom:1px solid #ddd;padding:6px 4px;text-align:left} th{font-size:11px;text-transform:uppercase;color:#666}
      .r{text-align:right} tfoot td{font-weight:700;border-top:2px solid #111}
    </style></head><body>
    <h1>Liquidación de comisiones #${l.id}</h1>
    <p><strong>Vendedor:</strong> ${esc(l.vendedor_nombre ?? '—')}</p>
    <p><strong>Semana:</strong> ${rangoSemana(l)}</p>
    <p><strong>Fecha de pago:</strong> ${fechaCorta(l.fecha_pago, true)}${l.medio_pago ? ` · ${esc(l.medio_pago)}` : ''}</p>
    ${l.notas ? `<p><strong>Notas:</strong> ${esc(l.notas)}</p>` : ''}
    ${l.estado === 'anulada' ? '<p><strong>ANULADA</strong></p>' : ''}
    <table><thead><tr><th>Canal</th><th>Cliente</th><th>Fecha</th><th class="r">Base</th><th class="r">Tasa</th><th class="r">Comisión</th></tr></thead>
    <tbody>${filas}</tbody>
    <tfoot><tr><td colspan="5">Total</td><td class="r">${pesos(l.total)}</td></tr></tfoot></table>
    <script>window.onload=()=>window.print()</script>
    </body></html>`)
  w.document.close()
}

// ─── Compartido por "A liquidar" y "Detalle" ─────────────────────────────────

function FiltroVendedor({ vendedores, value, onChange }: {
  vendedores: VendedorOpcion[]
  value: string
  onChange: (v: string) => void
}) {
  return (
    <select
      aria-label="Filtrar por vendedor"
      value={value}
      onChange={e => onChange(e.target.value)}
      className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm"
    >
      <option value="">Todos los vendedores</option>
      {vendedores.map(v => <option key={v.id} value={v.id}>{v.nombre}</option>)}
    </select>
  )
}

function LinkVenta({ c }: { c: ComisionRow }) {
  const esPedido = c.pedido_id !== null
  if (!esPedido && c.sale_id === null) return null
  return (
    <Link
      href={esPedido ? `/admin/comercios/pedidos?pedido=${c.pedido_id}` : `/admin/ventas/${c.sale_id}`}
      target="_blank"
      // Con "opener" la pestaña nueva hereda el sessionStorage: sin "recordarme" la sesión vive ahí.
      rel="opener"
      className="inline-flex items-center gap-1 whitespace-nowrap text-blue-600 hover:text-blue-800 hover:underline"
    >
      {esPedido ? `Pedido #${c.pedido_id}` : `Venta #${c.sale_id}`}
      <ExternalLink className="h-3 w-3" />
    </Link>
  )
}

function EstadoItem({ ok, parcial, si, no }: { ok: boolean; parcial?: string; si: string; no: string }) {
  const color = ok ? 'bg-emerald-100 text-emerald-700' : parcial ? 'bg-sky-100 text-sky-700' : 'bg-amber-100 text-amber-700'
  return (
    <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${color}`}>
      {ok ? si : parcial ?? no}
    </span>
  )
}

/** Ítems de una venta con su estado de entrega y cobro (sólo lectura). */
function ItemsVenta({ apiKey, ventaId }: { apiKey: string; ventaId: number }) {
  const [items, setItems] = useState<VentaItem[] | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let vigente = true
    apiFetch(`/admin/sales/${ventaId}`, apiKey)
      .then(res => { if (!res.ok) throw new Error(); return res.json() })
      .then((venta: { items: VentaItem[] }) => { if (vigente) setItems(venta.items) })
      .catch(() => { if (vigente) setError(true) })
    return () => { vigente = false }
  }, [apiKey, ventaId])

  if (error) return <p className="text-xs text-red-600">No se pudieron cargar los ítems de la venta.</p>
  if (!items) return <p className="text-xs text-gray-400">Cargando ítems...</p>
  if (items.length === 0) return <p className="text-xs text-gray-500">La venta no tiene ítems.</p>
  return (
    <div className="overflow-x-auto bg-white border border-gray-200 rounded-lg">
      <table className="w-full text-xs">
        <thead>
          <tr className="bg-gray-100 text-gray-500">
            <th className="text-left px-3 py-1.5">Producto</th>
            <th className="text-right px-3 py-1.5">Cant.</th>
            <th className="text-center px-3 py-1.5">Entrega</th>
            <th className="text-center px-3 py-1.5">Cobro</th>
            <th className="text-right px-3 py-1.5">Precio</th>
            <th className="text-right px-3 py-1.5">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {items.map(i => (
            <tr key={i.id}>
              <td className="px-3 py-1.5 text-gray-800">
                <span className="inline-flex items-center gap-2">
                  {i.color && (
                    <span className="w-3 h-3 rounded-full border border-gray-300 shrink-0" style={{ backgroundColor: i.color }} />
                  )}
                  {i.product_name ?? 'Producto manual'}
                </span>
              </td>
              <td className="px-3 py-1.5 text-right text-gray-600">{i.quantity}</td>
              <td className="px-3 py-1.5 text-center">
                <EstadoItem
                  ok={i.delivered}
                  parcial={i.delivered_quantity > 0 ? `${i.delivered_quantity} de ${i.quantity}` : undefined}
                  si="Entregado"
                  no="Sin entregar"
                />
              </td>
              <td className="px-3 py-1.5 text-center"><EstadoItem ok={i.paid} si="Cobrado" no="Sin cobrar" /></td>
              <td className="px-3 py-1.5 text-right text-gray-600">{pesos(Number(i.unit_price))}</td>
              <td className="px-3 py-1.5 text-right font-medium text-gray-800">{pesos(Number(i.total_price))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Tabla de comisiones: cada fila es una venta que se puede abrir o expandir para ver sus ítems. */
function TablaComisiones({ apiKey, comisiones, seleccion, renderTasa, renderMonto, mostrarVendedor = false, mostrarEstado = false }: {
  apiKey: string
  comisiones: ComisionRow[]
  seleccion?: { ids: Set<number>; onToggle: (id: number) => void }
  renderTasa?: (c: ComisionRow) => ReactNode
  renderMonto?: (c: ComisionRow) => ReactNode
  mostrarVendedor?: boolean
  mostrarEstado?: boolean
}) {
  const [abiertas, setAbiertas] = useState<Set<number>>(new Set())
  const columnas = 7 + (seleccion ? 1 : 0) + (mostrarVendedor ? 1 : 0) + (mostrarEstado ? 1 : 0)

  function toggle(id: number) {
    setAbiertas(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-gray-500">
          {seleccion && <th className="w-8" />}
          <th className="w-7" />
          <th className="text-left py-1 pr-3">Canal</th>
          {mostrarVendedor && <th className="text-left py-1 pr-3">Vendedor</th>}
          <th className="text-left py-1 pr-3">Cliente</th>
          <th className="text-left py-1 pr-3">Fecha</th>
          <th className="text-right py-1 pr-3">Base</th>
          <th className="text-right py-1 pr-3">Tasa</th>
          <th className="text-right py-1">Comisión</th>
          {mostrarEstado && <th className="text-right py-1 pl-3">Estado</th>}
        </tr>
      </thead>
      <tbody>
        {comisiones.map(c => {
          const abierta = abiertas.has(c.id)
          return (
            <Fragment key={c.id}>
              <tr className="border-t border-gray-200">
                {seleccion && (
                  <td className="py-1.5">
                    <input
                      type="checkbox"
                      aria-label={`Seleccionar comisión de ${c.cliente_nombre ?? 'la venta'}`}
                      checked={seleccion.ids.has(c.id)}
                      onChange={() => seleccion.onToggle(c.id)}
                    />
                  </td>
                )}
                <td className="py-1.5">
                  {c.venta_id !== null && (
                    <button
                      onClick={() => toggle(c.id)}
                      aria-expanded={abierta}
                      aria-label={abierta ? 'Ocultar ítems' : 'Ver ítems'}
                      className="p-1 text-gray-400 hover:text-gray-700"
                    >
                      {abierta ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </button>
                  )}
                </td>
                <td className="py-1.5 pr-3">
                  <span className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${CANAL_COLOR[c.canal]}`}>
                    {CANAL_LABEL[c.canal]}
                  </span>
                </td>
                {mostrarVendedor && <td className="py-1.5 pr-3 text-gray-700">{c.vendedor_nombre ?? '—'}</td>}
                <td className="py-1.5 pr-3 text-gray-700">
                  {c.cliente_nombre ?? '—'}
                  <span className="text-gray-400"> · </span>
                  <LinkVenta c={c} />
                </td>
                <td className="py-1.5 pr-3 text-gray-500 whitespace-nowrap">{fechaHoraAr(c.created_at)}</td>
                <td className="py-1.5 pr-3 text-right text-gray-500">{pesos(c.base)}</td>
                <td className="py-1.5 pr-3 text-right text-gray-500">{renderTasa ? renderTasa(c) : `${(c.tasa * 100).toFixed(1)}%`}</td>
                <td className="py-1.5 text-right font-medium text-gray-800">{renderMonto ? renderMonto(c) : pesos(c.monto)}</td>
                {mostrarEstado && (
                  <td className="py-1.5 pl-3 text-right">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        c.estado === 'liquidada' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      {c.estado === 'liquidada' ? 'Liquidada' : 'Pendiente'}
                    </span>
                  </td>
                )}
              </tr>
              {abierta && c.venta_id !== null && (
                <tr>
                  <td colSpan={columnas} className="pb-3 pl-7">
                    <ItemsVenta apiKey={apiKey} ventaId={c.venta_id} />
                  </td>
                </tr>
              )}
            </Fragment>
          )
        })}
      </tbody>
    </table>
  )
}

interface DatosPago {
  fecha: string
  medio: string
  notas: string
  registrarGasto: boolean
}

const pagoInicial = (): DatosPago => ({ fecha: hoyAr(), medio: 'Transferencia', notas: '', registrarGasto: true })

const pagoBody = (p: DatosPago) => ({
  fecha_pago: p.fecha || undefined,
  medio_pago: p.medio || undefined,
  notas: p.notas || undefined,
  registrar_gasto: p.registrarGasto,
})

function FormPago({ pago, onChange, onLiquidar, liquidando, deshabilitado, textoBoton, textoGasto, error }: {
  pago: DatosPago
  onChange: (p: DatosPago) => void
  onLiquidar: () => void
  liquidando: boolean
  deshabilitado: boolean
  textoBoton: string
  textoGasto: string
  error: string | null
}) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="text-xs text-gray-500 space-y-1">
          <span>Fecha de pago</span>
          <input
            type="date"
            value={pago.fecha}
            onChange={e => onChange({ ...pago, fecha: e.target.value })}
            className="block w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm text-gray-900"
          />
        </label>
        <label className="text-xs text-gray-500 space-y-1">
          <span>Medio de pago</span>
          <input
            list="medios-pago"
            value={pago.medio}
            onChange={e => onChange({ ...pago, medio: e.target.value })}
            className="block w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm text-gray-900"
          />
          <datalist id="medios-pago">
            {MEDIOS_PAGO.map(m => <option key={m} value={m} />)}
          </datalist>
        </label>
        <label className="text-xs text-gray-500 space-y-1">
          <span>Notas (opcional)</span>
          <input
            value={pago.notas}
            onChange={e => onChange({ ...pago, notas: e.target.value })}
            className="block w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm text-gray-900"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={pago.registrarGasto} onChange={e => onChange({ ...pago, registrarGasto: e.target.checked })} />
          {textoGasto}
        </label>
        <button
          onClick={onLiquidar}
          disabled={liquidando || deshabilitado}
          className="text-sm font-medium bg-emerald-600 text-white rounded-lg px-4 py-2 hover:bg-emerald-700 disabled:opacity-50"
        >
          {liquidando ? 'Liquidando...' : textoBoton}
        </button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  )
}

type Tab = 'liquidar' | 'historial' | 'detalle'

export default function ComisionesAdminPage() {
  const apiKey = useApiKey() ?? ''
  const [tab, setTab] = useState<Tab>('liquidar')
  const [pendientesBackfill, setPendientesBackfill] = useState<VentaPendiente[]>([])
  const [vendedores, setVendedores] = useState<VendedorOpcion[]>([])
  const [generando, setGenerando] = useState<number | null>(null)
  const [generandoTodas, setGenerandoTodas] = useState(false)
  // Se incrementa después de cualquier cambio para que cada pestaña recargue.
  const [version, setVersion] = useState(0)
  const refrescar = useCallback(() => setVersion(v => v + 1), [])

  useEffect(() => {
    if (!apiKey) return
    apiFetch('/admin/ventas-minoristas/pendientes-comision', apiKey)
      .then(res => (res.ok ? res.json() : []))
      .then(setPendientesBackfill)
  }, [apiKey, version])

  useEffect(() => {
    if (!apiKey) return
    apiFetch('/admin/vendedores', apiKey)
      .then(res => (res.ok ? res.json() : []))
      .then(setVendedores)
  }, [apiKey])

  async function generarComision(sale_id: number) {
    setGenerando(sale_id)
    await apiFetch(`/admin/ventas-minoristas/${sale_id}/generar-comision`, apiKey, { method: 'POST' })
    setGenerando(null)
    refrescar()
  }

  async function generarTodasLasPendientes() {
    setGenerandoTodas(true)
    await apiFetch('/admin/ventas-minoristas/generar-comisiones-pendientes', apiKey, { method: 'POST' })
    setGenerandoTodas(false)
    refrescar()
  }

  const TABS: { key: Tab; label: string }[] = [
    { key: 'liquidar', label: 'A liquidar' },
    { key: 'historial', label: 'Historial' },
    { key: 'detalle', label: 'Detalle' },
  ]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Comisiones</h1>
        <p className="text-sm text-gray-500 mt-0.5">Se liquidan por semana, de lunes a domingo.</p>
      </div>

      {pendientesBackfill.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-amber-900">
              Ventas minoristas pagadas sin comisión generada ({pendientesBackfill.length})
            </h2>
            <button
              onClick={generarTodasLasPendientes}
              disabled={generandoTodas || generando !== null}
              className="text-xs font-medium bg-amber-700 text-white rounded-lg px-3 py-1.5 hover:bg-amber-800 disabled:opacity-50"
            >
              {generandoTodas ? 'Generando...' : 'Generar todas'}
            </button>
          </div>
          <div className="space-y-2">
            {pendientesBackfill.map(v => (
              <div key={v.sale_id} className="flex items-center justify-between bg-white rounded-lg px-3 py-2 text-sm">
                <div>
                  <span className="font-medium text-gray-800">{v.cliente_nombre ?? `Venta #${v.sale_id}`}</span>
                  <span className="text-gray-400"> · {pesos(v.total)} · </span>
                  <span className="text-gray-500">{v.vendedor_nombre ?? 'sin vendedor'}</span>
                </div>
                <button
                  onClick={() => generarComision(v.sale_id)}
                  disabled={generando === v.sale_id}
                  className="text-xs font-medium bg-amber-600 text-white rounded-lg px-3 py-1.5 hover:bg-amber-700 disabled:opacity-50"
                >
                  {generando === v.sale_id ? 'Generando...' : 'Generar comisión'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex gap-1 border-b border-gray-200">
        {TABS.map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 ${
              tab === t.key ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'liquidar' && <TabLiquidar apiKey={apiKey} vendedores={vendedores} version={version} onCambio={refrescar} />}
      {tab === 'historial' && <TabHistorial apiKey={apiKey} version={version} onCambio={refrescar} />}
      {tab === 'detalle' && <TabDetalle apiKey={apiKey} vendedores={vendedores} version={version} onCambio={refrescar} />}
    </div>
  )
}

// ─── A liquidar ──────────────────────────────────────────────────────────────

function TabLiquidar({ apiKey, vendedores, version, onCambio }: {
  apiKey: string
  vendedores: VendedorOpcion[]
  version: number
  onCambio: () => void
}) {
  const [filtroVendedor, setFiltroVendedor] = useState('')
  const [semanas, setSemanas] = useState<SemanaInfo[]>([])
  const [semanaSel, setSemanaSel] = useState<string | null>(null)
  // Vendedor de las semanas en pantalla: sólo se salta de semana al cambiarlo, no al refrescar.
  const vendedorCargado = useRef('')
  const [resumen, setResumen] = useState<ResumenSemana | null>(null)
  const [loading, setLoading] = useState(true)
  const [expandido, setExpandido] = useState<number | null>(null)
  // vendedor_id -> ids de comisiones tildadas
  const [seleccion, setSeleccion] = useState<Record<number, Set<number>>>({})
  const [verTodo, setVerTodo] = useState(false)
  const [pago, setPago] = useState<DatosPago>(pagoInicial)
  const [liquidando, setLiquidando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  useEffect(() => {
    if (!apiKey) return
    // Si se cambia de vendedor antes de que responda, se descarta la respuesta vieja.
    let vigente = true
    apiFetch(`/admin/liquidaciones/semanas${filtroVendedor ? `?vendedor_id=${filtroVendedor}` : ''}`, apiKey)
      .then(res => (res.ok ? res.json() : []))
      .then((data: SemanaInfo[]) => {
        if (!vigente) return
        setSemanas(data)
        const ultima = data.find(s => s.cerrada)?.semana_desde ?? data[0]?.semana_desde ?? null
        // Al elegir un vendedor, su semana impaga más vieja; si no debe ninguna, la última cerrada.
        const impagas = data.filter(s => s.cerrada && s.pendiente_cantidad > 0)
        const inicial = (filtroVendedor && impagas[impagas.length - 1]?.semana_desde) || ultima
        const cambioVendedor = vendedorCargado.current !== filtroVendedor
        vendedorCargado.current = filtroVendedor
        setSemanaSel(sel => (cambioVendedor || !sel ? inicial : sel))
      })
    return () => { vigente = false }
  }, [apiKey, filtroVendedor, version])

  useEffect(() => {
    if (!apiKey || !semanaSel) return
    setLoading(true)
    apiFetch(`/admin/liquidaciones/semana?desde=${semanaSel}`, apiKey)
      .then(res => (res.ok ? res.json() : null))
      .then((data: ResumenSemana | null) => {
        setResumen(data)
        const inicial: Record<number, Set<number>> = {}
        data?.vendedores.forEach(v => { inicial[v.vendedor_id] = new Set(v.comisiones.map(c => c.id)) })
        setSeleccion(inicial)
        setExpandido(null)
        setLoading(false)
      })
  }, [apiKey, semanaSel, version])

  const ultimaCerrada = semanas.find(s => s.cerrada)?.semana_desde
  // Por vendedor se cuentan todas las impagas; en general, sólo las anteriores a la última cerrada.
  const atrasadas = semanas.filter(
    s => s.cerrada && s.pendiente_cantidad > 0 && (filtroVendedor !== '' || s.semana_desde !== ultimaCerrada),
  )
  const nombreFiltro = vendedores.find(v => String(v.id) === filtroVendedor)?.nombre ?? 'El vendedor'

  // Con el filtro puesto, los totales, "seleccionar todos" y el botón Liquidar
  // cuentan sólo lo que se ve: nunca se liquida a un vendedor oculto.
  const visibles = useMemo(
    () => (resumen?.vendedores ?? []).filter(v => !filtroVendedor || String(v.vendedor_id) === filtroVendedor),
    [resumen, filtroVendedor],
  )
  const liquidacionesVisibles = (resumen?.liquidaciones ?? []).filter(
    l => !filtroVendedor || String(l.vendedor_id) === filtroVendedor,
  )
  const pendienteVisible = visibles.reduce((s, v) => s + v.total, 0)
  const liquidadoVisible = liquidacionesVisibles.reduce((s, l) => s + l.total, 0)

  const seleccionados = useMemo(() => {
    return visibles
      .map(v => {
        const ids = seleccion[v.vendedor_id] ?? new Set<number>()
        const total = v.comisiones.filter(c => ids.has(c.id)).reduce((s, c) => s + c.monto, 0)
        return { vendedor: v, ids, total }
      })
      .filter(x => x.ids.size > 0)
  }, [visibles, seleccion])
  const totalSeleccionado = seleccionados.reduce((s, x) => s + x.total, 0)

  function toggleVendedor(v: VendedorSemana) {
    setSeleccion(prev => {
      const actual = prev[v.vendedor_id] ?? new Set<number>()
      const todas = actual.size === v.comisiones.length
      return { ...prev, [v.vendedor_id]: todas ? new Set() : new Set(v.comisiones.map(c => c.id)) }
    })
  }

  function toggleComision(vendedorId: number, comisionId: number) {
    setSeleccion(prev => {
      const next = new Set(prev[vendedorId] ?? [])
      if (next.has(comisionId)) next.delete(comisionId)
      else next.add(comisionId)
      return { ...prev, [vendedorId]: next }
    })
  }

  const todosTildados = visibles.every(v => (seleccion[v.vendedor_id]?.size ?? 0) === v.comisiones.length)

  function toggleTodos() {
    setSeleccion(prev => {
      const next = { ...prev }
      visibles.forEach(v => { next[v.vendedor_id] = todosTildados ? new Set() : new Set(v.comisiones.map(c => c.id)) })
      return next
    })
  }

  async function liquidar() {
    if (!resumen || seleccionados.length === 0) return
    const msg = `¿Liquidar la semana ${rangoSemana(resumen)}?\n\n` +
      seleccionados.map(x => `• ${x.vendedor.vendedor_nombre ?? `Vendedor #${x.vendedor.vendedor_id}`}: ${pesos(x.total)}`).join('\n') +
      `\n\nTotal: ${pesos(totalSeleccionado)}` +
      (pago.registrarGasto ? '\nSe registra un gasto por vendedor.' : '')
    if (!window.confirm(msg)) return

    setLiquidando(true)
    setError(null)
    setOk(null)
    const res = await apiFetch('/admin/liquidaciones', apiKey, {
      method: 'POST',
      body: JSON.stringify({
        semana_desde: resumen.semana_desde,
        ...pagoBody(pago),
        // Siempre mandamos los ids para liquidar exactamente lo que se ve en pantalla.
        vendedores: seleccionados.map(x => ({ vendedor_id: x.vendedor.vendedor_id, comision_ids: Array.from(x.ids) })),
      }),
    })
    setLiquidando(false)
    if (!res.ok) {
      setError(await errorDe(res))
      return
    }
    const creadas: Liquidacion[] = await res.json()
    setOk(`Listo: ${creadas.length} ${creadas.length === 1 ? 'liquidación' : 'liquidaciones'} por ${pesos(creadas.reduce((s, l) => s + l.total, 0))}.`)
    setPago(p => ({ ...p, notas: '' }))
    onCambio()
  }

  function estiloSemana(s: SemanaInfo) {
    if (s.en_curso) return 'border-gray-200 bg-gray-50 text-gray-600'
    if (s.pendiente_cantidad === 0) return 'border-emerald-200 bg-emerald-50 text-emerald-800'
    if (s.semana_desde === ultimaCerrada) return 'border-amber-300 bg-amber-50 text-amber-900'
    return 'border-red-300 bg-red-50 text-red-800'
  }

  return (
    <div className="space-y-4">
      <PagosAnteriores apiKey={apiKey} onCambio={onCambio} />

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-gray-700">Vendedor</span>
        <FiltroVendedor vendedores={vendedores} value={filtroVendedor} onChange={setFiltroVendedor} />
      </div>

      {atrasadas.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-800">
          <span>
          {filtroVendedor
            ? `${nombreFiltro} tiene ${atrasadas.length} semana${atrasadas.length === 1 ? '' : 's'} sin liquidar `
            : `Hay ${atrasadas.length} semana${atrasadas.length === 1 ? '' : 's'} anterior${atrasadas.length === 1 ? '' : 'es'} con comisiones sin liquidar `}
          ({pesos(atrasadas.reduce((s, x) => s + x.pendiente_total, 0))}).
          </span>
          {!verTodo && (
            <button
              onClick={() => { setOk(null); setVerTodo(true) }}
              className="text-xs font-medium bg-red-700 text-white rounded-lg px-3 py-1.5 hover:bg-red-800"
            >
              Ver todo lo pendiente
            </button>
          )}
        </div>
      )}

      {verTodo ? (
        <PendientesTodo
          apiKey={apiKey}
          vendedorId={filtroVendedor}
          version={version}
          onCambio={onCambio}
          onVolver={() => setVerTodo(false)}
        />
      ) : (
      <>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {semanas.map(s => (
          <button
            key={s.semana_desde}
            onClick={() => setSemanaSel(s.semana_desde)}
            className={`shrink-0 rounded-lg border px-3 py-2 text-left ${estiloSemana(s)} ${
              semanaSel === s.semana_desde ? 'ring-2 ring-primary-500' : ''
            }`}
          >
            <p className="text-xs font-semibold whitespace-nowrap">{fechaCorta(s.semana_desde)} – {fechaCorta(s.semana_hasta)}</p>
            <p className="text-[11px] whitespace-nowrap">
              {s.en_curso
                ? `En curso · ${pesos(s.pendiente_total)}`
                : s.pendiente_cantidad > 0
                  ? `Pendiente ${pesos(s.pendiente_total)}`
                  : s.liquidado_total > 0 ? `Liquidada ${pesos(s.liquidado_total)}` : 'Sin comisiones'}
            </p>
          </button>
        ))}
      </div>

      {loading || !resumen ? (
        <p className="text-sm text-gray-400">Cargando...</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-gray-900">Semana del {rangoSemana(resumen)}</h2>
              <p className="text-sm text-gray-500">
                Pendiente {pesos(pendienteVisible)}
                {liquidadoVisible > 0 && <> · Ya liquidado {pesos(liquidadoVisible)}</>}
              </p>
            </div>
          </div>

          {resumen.en_curso && (
            <div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm text-gray-600">
              Semana en curso: se puede liquidar a partir del lunes {fechaCorta(sumarDias(resumen.semana_hasta, 1))}.
            </div>
          )}

          {visibles.length === 0 ? (
            <p className="text-sm text-gray-500">
              No hay comisiones pendientes {filtroVendedor ? 'de este vendedor ' : ''}en esta semana.
            </p>
          ) : (
            <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50">
                    <th className="px-4 py-3 w-8">
                      {resumen.cerrada && (
                        <input
                          type="checkbox"
                          aria-label="Seleccionar todos"
                          checked={todosTildados}
                          onChange={toggleTodos}
                        />
                      )}
                    </th>
                    <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Vendedor</th>
                    <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Comisiones</th>
                    <th className="hidden sm:table-cell text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Mayorista</th>
                    <th className="hidden sm:table-cell text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Minorista</th>
                    <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">A pagar</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {visibles.map(v => {
                    const ids = seleccion[v.vendedor_id] ?? new Set<number>()
                    const parcial = ids.size > 0 && ids.size < v.comisiones.length
                    const aPagar = v.comisiones.filter(c => ids.has(c.id)).reduce((s, c) => s + c.monto, 0)
                    const abierto = expandido === v.vendedor_id
                    return (
                      <Fragment key={v.vendedor_id}>
                        <tr className="hover:bg-gray-50">
                          <td className="px-4 py-3">
                            {resumen.cerrada && (
                              <input
                                type="checkbox"
                                aria-label={`Seleccionar ${v.vendedor_nombre ?? ''}`}
                                checked={ids.size === v.comisiones.length}
                                ref={el => { if (el) el.indeterminate = parcial }}
                                onChange={() => toggleVendedor(v)}
                              />
                            )}
                          </td>
                          <td className="px-4 py-3 font-medium text-gray-800">{v.vendedor_nombre ?? `Vendedor #${v.vendedor_id}`}</td>
                          <td className="px-4 py-3 text-right text-gray-600">{v.cantidad}</td>
                          <td className="hidden sm:table-cell px-4 py-3 text-right text-gray-600">{pesos(v.total_mayorista)}</td>
                          <td className="hidden sm:table-cell px-4 py-3 text-right text-gray-600">{pesos(v.total_minorista)}</td>
                          <td className="px-4 py-3 text-right font-semibold text-gray-900">
                            {pesos(resumen.cerrada ? aPagar : v.total)}
                            {parcial && <span className="block text-[11px] font-normal text-gray-400">de {pesos(v.total)}</span>}
                          </td>
                          <td className="px-2 py-3">
                            <button
                              onClick={() => setExpandido(abierto ? null : v.vendedor_id)}
                              aria-label="Ver detalle"
                              className="p-1 text-gray-400 hover:text-gray-700"
                            >
                              {abierto ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            </button>
                          </td>
                        </tr>
                        {abierto && (
                          <tr>
                            <td colSpan={7} className="bg-gray-50 px-4 py-3">
                              <TablaComisiones
                                apiKey={apiKey}
                                comisiones={v.comisiones}
                                seleccion={resumen.cerrada ? { ids, onToggle: id => toggleComision(v.vendedor_id, id) } : undefined}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {resumen.cerrada && visibles.length > 0 && (
            <FormPago
              pago={pago}
              onChange={setPago}
              onLiquidar={liquidar}
              liquidando={liquidando}
              deshabilitado={seleccionados.length === 0}
              textoBoton={`Liquidar ${seleccionados.length} vendedor${seleccionados.length === 1 ? '' : 'es'} · ${pesos(totalSeleccionado)}`}
              textoGasto="Registrar como gasto (uno por vendedor)"
              error={error}
            />
          )}
          {ok && <p className="text-sm text-emerald-700">{ok}</p>}

          {liquidacionesVisibles.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-gray-700 mb-2">Ya liquidado en esta semana</h3>
              <div className="bg-white border border-gray-200 rounded-xl divide-y divide-gray-100">
                {liquidacionesVisibles.map(l => (
                  <div key={l.id} className="flex items-center justify-between px-4 py-2 text-sm">
                    <span className="text-gray-800">
                      {l.vendedor_nombre ?? `Vendedor #${l.vendedor_id}`}
                      <span className="text-gray-400"> · {l.cantidad} comisiones · pagado {fechaCorta(l.fecha_pago)}{l.medio_pago ? ` · ${l.medio_pago}` : ''}</span>
                    </span>
                    <span className="font-medium text-emerald-700">{pesos(l.total)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      </>
      )}
    </div>
  )
}

// ─── Todo lo pendiente (varias semanas juntas) ──────────────────────────────

interface SemanaPendiente {
  semana_desde: string
  semana_hasta: string
  vendedores: VendedorSemana[]
  total_pendiente: number
}

function CheckGrupo({ ids, seleccion, onChange, label }: {
  ids: number[]
  seleccion: Set<number>
  onChange: (ids: number[], tildar: boolean) => void
  label: string
}) {
  const tildados = ids.filter(id => seleccion.has(id)).length
  const todos = ids.length > 0 && tildados === ids.length
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={todos}
      ref={el => { if (el) el.indeterminate = tildados > 0 && !todos }}
      onChange={() => onChange(ids, !todos)}
    />
  )
}

function PendientesTodo({ apiKey, vendedorId, version, onCambio, onVolver }: {
  apiKey: string
  vendedorId: string
  version: number
  onCambio: () => void
  onVolver: () => void
}) {
  // null = cargando
  const [semanas, setSemanas] = useState<SemanaPendiente[] | null>(null)
  const [seleccion, setSeleccion] = useState<Set<number>>(new Set())
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set())
  const [pago, setPago] = useState<DatosPago>(pagoInicial)
  const [liquidando, setLiquidando] = useState(false)
  const [errorCarga, setErrorCarga] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  useEffect(() => { setOk(null); setError(null) }, [vendedorId])

  useEffect(() => {
    if (!apiKey) return
    let vigente = true
    setSemanas(null)
    setErrorCarga(false)
    apiFetch(`/admin/liquidaciones/pendientes${vendedorId ? `?vendedor_id=${vendedorId}` : ''}`, apiKey)
      .then(res => { if (!res.ok) throw new Error(); return res.json() })
      .then((data: SemanaPendiente[]) => {
        if (!vigente) return
        setSemanas(data)
        setSeleccion(new Set(data.flatMap(s => s.vendedores.flatMap(v => v.comisiones.map(c => c.id)))))
      })
      .catch(() => { if (vigente) setErrorCarga(true) })
    return () => { vigente = false }
  }, [apiKey, vendedorId, version])

  // Lo tildado, por semana y vendedor: es exactamente lo que se liquida.
  const elegido = useMemo(() => (semanas ?? [])
    .map(s => ({
      semana: s,
      vendedores: s.vendedores
        .map(v => {
          const cs = v.comisiones.filter(c => seleccion.has(c.id))
          return { vendedor: v, ids: cs.map(c => c.id), total: cs.reduce((t, c) => t + c.monto, 0) }
        })
        .filter(x => x.ids.length > 0),
    }))
    .filter(x => x.vendedores.length > 0), [semanas, seleccion])
  const total = elegido.reduce((t, s) => t + s.vendedores.reduce((u, v) => u + v.total, 0), 0)

  function tildar(ids: number[], valor: boolean) {
    setSeleccion(prev => {
      const next = new Set(prev)
      ids.forEach(id => { if (valor) next.add(id); else next.delete(id) })
      return next
    })
  }

  function toggleAbierto(clave: string) {
    setAbiertos(prev => {
      const next = new Set(prev)
      if (next.has(clave)) next.delete(clave)
      else next.add(clave)
      return next
    })
  }

  async function liquidar() {
    if (elegido.length === 0) return
    const msg = `¿Liquidar ${elegido.length} semana${elegido.length === 1 ? '' : 's'}?\n\n` +
      elegido.map(s => `${rangoSemana(s.semana)}\n` + s.vendedores
        .map(v => `  • ${v.vendedor.vendedor_nombre ?? `Vendedor #${v.vendedor.vendedor_id}`}: ${pesos(v.total)}`).join('\n')).join('\n') +
      `\n\nTotal: ${pesos(total)}` +
      (pago.registrarGasto ? '\nSe registra un gasto por vendedor y semana.' : '')
    if (!window.confirm(msg)) return

    setLiquidando(true)
    setError(null)
    setOk(null)
    try {
      const res = await apiFetch('/admin/liquidaciones/varias', apiKey, {
        method: 'POST',
        body: JSON.stringify({
          ...pagoBody(pago),
          semanas: elegido.map(s => ({
            semana_desde: s.semana.semana_desde,
            vendedores: s.vendedores.map(v => ({ vendedor_id: v.vendedor.vendedor_id, comision_ids: v.ids })),
          })),
        }),
      })
      if (!res.ok) {
        setError(await errorDe(res))
        return
      }
      const creadas: Liquidacion[] = await res.json()
      setOk(`Listo: ${creadas.length} ${creadas.length === 1 ? 'liquidación' : 'liquidaciones'} por ${pesos(creadas.reduce((t, l) => t + l.total, 0))}.`)
      setPago(p => ({ ...p, notas: '' }))
      onCambio()
    } catch {
      setError('Se cortó la conexión. Antes de reintentar, revisá en Historial si la liquidación quedó registrada.')
    } finally {
      setLiquidando(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-gray-900">Todo lo pendiente</h2>
        <button onClick={onVolver} className="text-sm text-blue-600 hover:underline">Volver a semanas</button>
      </div>
      {ok && <p className="text-sm text-emerald-700">{ok}</p>}

      {errorCarga ? (
        <p className="text-sm text-red-600">No se pudo cargar lo pendiente. Volvé a semanas e intentá de nuevo.</p>
      ) : !semanas ? (
        <p className="text-sm text-gray-400">Cargando...</p>
      ) : semanas.length === 0 ? (
        <p className="text-sm text-gray-500">No quedan comisiones pendientes de semanas cerradas.</p>
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm text-gray-700 w-fit">
            <CheckGrupo
              ids={semanas.flatMap(s => s.vendedores.flatMap(v => v.comisiones.map(c => c.id)))}
              seleccion={seleccion}
              onChange={tildar}
              label="Seleccionar todo lo pendiente"
            />
            Seleccionar todo
          </label>
          {semanas.map(s => (
            <div key={s.semana_desde} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
              <div className="flex items-center gap-3 bg-gray-50 px-4 py-2 border-b border-gray-100">
                <CheckGrupo
                  ids={s.vendedores.flatMap(v => v.comisiones.map(c => c.id))}
                  seleccion={seleccion}
                  onChange={tildar}
                  label={`Seleccionar semana del ${rangoSemana(s)}`}
                />
                <h3 className="text-sm font-semibold text-gray-800">Semana del {rangoSemana(s)}</h3>
                <span className="ml-auto text-sm font-semibold text-gray-900">{pesos(s.total_pendiente)}</span>
              </div>
              <div className="divide-y divide-gray-100">
                {s.vendedores.map(v => {
                  const clave = `${s.semana_desde}-${v.vendedor_id}`
                  const abierto = abiertos.has(clave)
                  const nombre = v.vendedor_nombre ?? `Vendedor #${v.vendedor_id}`
                  return (
                    <div key={clave}>
                      <div className="flex items-center gap-3 px-4 py-2 text-sm">
                        <CheckGrupo
                          ids={v.comisiones.map(c => c.id)}
                          seleccion={seleccion}
                          onChange={tildar}
                          label={`Seleccionar ${nombre}, semana del ${rangoSemana(s)}`}
                        />
                        <button
                          onClick={() => toggleAbierto(clave)}
                          aria-expanded={abierto}
                          className="flex items-center gap-1 font-medium text-gray-800 hover:underline"
                        >
                          {abierto ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {nombre}
                        </button>
                        <span className="text-gray-400">{v.cantidad} {v.cantidad === 1 ? 'comisión' : 'comisiones'}</span>
                        <span className="ml-auto text-gray-900">{pesos(v.total)}</span>
                      </div>
                      {abierto && (
                        <div className="bg-gray-50 px-4 py-3 overflow-x-auto">
                          <TablaComisiones
                            apiKey={apiKey}
                            comisiones={v.comisiones}
                            seleccion={{ ids: seleccion, onToggle: id => tildar([id], !seleccion.has(id)) }}
                          />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
          <FormPago
            pago={pago}
            onChange={setPago}
            onLiquidar={liquidar}
            liquidando={liquidando}
            deshabilitado={elegido.length === 0}
            textoBoton={`Liquidar ${elegido.length} semana${elegido.length === 1 ? '' : 's'} · ${pesos(total)}`}
            textoGasto="Registrar como gasto (uno por vendedor y semana)"
            error={error}
          />
        </>
      )}
    </div>
  )
}

// ─── Pagos anteriores ────────────────────────────────────────────────────────

interface ResumenPagosAnteriores {
  hasta: string
  desde: string | null
  cantidad: number
  total: number
  vendedores: { vendedor_id: number; vendedor_nombre: string | null; semanas: number; cantidad: number; total: number }[]
}

/** Marca como ya pagadas (liquidaciones históricas, sin gasto) todas las
 *  comisiones pendientes hasta un domingo: las que se pagaron por fuera
 *  antes de existir las liquidaciones semanales. */
function PagosAnteriores({ apiKey, onCambio }: { apiKey: string; onCambio: () => void }) {
  const [abierto, setAbierto] = useState(false)
  const [hasta, setHasta] = useState(ultimoDomingoCerrado())
  const [resumen, setResumen] = useState<ResumenPagosAnteriores | null>(null)
  const [cargando, setCargando] = useState(false)
  const [registrando, setRegistrando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  useEffect(() => {
    setResumen(null)
    setError(null)
    if (!abierto || !apiKey || !hasta) return
    if (!esDomingo(hasta)) { setError('La fecha de corte tiene que ser un domingo.'); return }
    setCargando(true)
    apiFetch(`/admin/liquidaciones/pagos-anteriores?hasta=${hasta}`, apiKey)
      .then(async res => {
        if (res.ok) setResumen(await res.json())
        else setError(await errorDe(res))
      })
      .finally(() => setCargando(false))
  }, [abierto, apiKey, hasta])

  async function registrar() {
    if (!resumen || resumen.cantidad === 0) return
    const msg = `¿Marcar como ya pagadas ${resumen.cantidad} comisiones (${pesos(resumen.total)}) hasta el ${fechaCorta(hasta, true)}?\n\n` +
      'Se registran como liquidaciones históricas por vendedor y semana, sin gasto. Se pueden anular desde el Historial.'
    if (!window.confirm(msg)) return
    setRegistrando(true)
    setError(null)
    const res = await apiFetch('/admin/liquidaciones/pagos-anteriores', apiKey, {
      method: 'POST',
      body: JSON.stringify({ hasta }),
    })
    setRegistrando(false)
    if (!res.ok) { setError(await errorDe(res)); return }
    const r: { liquidaciones: number; cantidad: number; total: number } = await res.json()
    setOk(`Listo: ${r.cantidad} comisiones (${pesos(r.total)}) quedaron registradas como pagadas en ${r.liquidaciones} liquidaciones históricas.`)
    setAbierto(false)
    onCambio()
  }

  return (
    <div className="bg-white border border-gray-200 rounded-xl">
      <button
        onClick={() => { setAbierto(a => !a); setOk(null) }}
        className="w-full flex items-center justify-between px-4 py-3 text-left"
      >
        <span>
          <span className="text-sm font-medium text-gray-800">Registrar pagos anteriores</span>
          <span className="block text-xs text-gray-500">Para las comisiones que ya pagaste por fuera, antes de liquidar desde acá.</span>
        </span>
        {abierto ? <ChevronDown className="h-4 w-4 text-gray-400" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}
      </button>
      {ok && !abierto && <p className="px-4 pb-3 text-sm text-emerald-700">{ok}</p>}
      {abierto && (
        <div className="border-t border-gray-100 px-4 py-3 space-y-3">
          <label className="flex flex-wrap items-center gap-2 text-sm text-gray-700">
            Ya pagué todo lo generado hasta el domingo
            <input
              type="date"
              value={hasta}
              onChange={e => setHasta(e.target.value)}
              className="border border-gray-300 rounded-lg px-2 py-1 text-sm"
            />
          </label>
          {cargando && <p className="text-sm text-gray-400">Calculando...</p>}
          {error && <p className="text-sm text-red-600">{error}</p>}
          {resumen && (
            resumen.cantidad === 0 ? (
              <p className="text-sm text-gray-500">No hay comisiones pendientes hasta esa fecha.</p>
            ) : (
              <>
                <p className="text-sm text-gray-600">
                  {resumen.cantidad} comisiones pendientes
                  {resumen.desde && <> desde la semana del {fechaCorta(resumen.desde, true)}</>}, por {pesos(resumen.total)}:
                </p>
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-gray-100">
                    {resumen.vendedores.map(v => (
                      <tr key={v.vendedor_id}>
                        <td className="py-1.5 text-gray-800">{v.vendedor_nombre ?? `Vendedor #${v.vendedor_id}`}</td>
                        <td className="py-1.5 text-gray-500">{v.semanas} semana{v.semanas === 1 ? '' : 's'} · {v.cantidad} comisiones</td>
                        <td className="py-1.5 text-right font-medium text-gray-900">{pesos(v.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-gray-500">No se registra ningún gasto: ya los pagaste en su momento.</p>
                  <button
                    onClick={registrar}
                    disabled={registrando}
                    className="text-sm font-medium bg-sky-600 text-white rounded-lg px-4 py-2 hover:bg-sky-700 disabled:opacity-50"
                  >
                    {registrando ? 'Registrando...' : `Marcar como pagado · ${pesos(resumen.total)}`}
                  </button>
                </div>
              </>
            )
          )}
        </div>
      )}
    </div>
  )
}

// ─── Historial ───────────────────────────────────────────────────────────────

function TabHistorial({ apiKey, version, onCambio }: { apiKey: string; version: number; onCambio: () => void }) {
  const [liquidaciones, setLiquidaciones] = useState<Liquidacion[]>([])
  const [loading, setLoading] = useState(true)
  const [filtroVendedor, setFiltroVendedor] = useState<string>('')
  const [incluirAnuladas, setIncluirAnuladas] = useState(false)
  const [abierta, setAbierta] = useState<number | null>(null)
  const [detalles, setDetalles] = useState<Record<number, Liquidacion>>({})
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!apiKey) return
    setLoading(true)
    const params = new URLSearchParams()
    if (incluirAnuladas) params.set('incluir_anuladas', 'true')
    apiFetch(`/admin/liquidaciones?${params.toString()}`, apiKey)
      .then(res => (res.ok ? res.json() : []))
      .then((data: Liquidacion[]) => { setLiquidaciones(data); setDetalles({}); setLoading(false) })
  }, [apiKey, incluirAnuladas, version])

  const vendedores = useMemo(() => {
    const m = new Map<number, string>()
    liquidaciones.forEach(l => m.set(l.vendedor_id, l.vendedor_nombre ?? `Vendedor #${l.vendedor_id}`))
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1]))
  }, [liquidaciones])

  const porSemana = useMemo(() => {
    const filtradas = filtroVendedor ? liquidaciones.filter(l => String(l.vendedor_id) === filtroVendedor) : liquidaciones
    const grupos = new Map<string, Liquidacion[]>()
    filtradas.forEach(l => {
      const lista = grupos.get(l.semana_desde) ?? []
      lista.push(l)
      grupos.set(l.semana_desde, lista)
    })
    return Array.from(grupos.entries())
  }, [liquidaciones, filtroVendedor])

  async function cargarDetalle(id: number): Promise<Liquidacion | null> {
    if (detalles[id]) return detalles[id]
    const res = await apiFetch(`/admin/liquidaciones/${id}`, apiKey)
    if (!res.ok) return null
    const d: Liquidacion = await res.json()
    setDetalles(prev => ({ ...prev, [id]: d }))
    return d
  }

  async function toggleDetalle(id: number) {
    if (abierta === id) { setAbierta(null); return }
    await cargarDetalle(id)
    setAbierta(id)
  }

  async function imprimir(id: number) {
    const d = await cargarDetalle(id)
    if (d) imprimirLiquidacion(d)
  }

  async function anular(l: Liquidacion) {
    const msg = `¿Anular la liquidación de ${l.vendedor_nombre ?? 'este vendedor'} (${pesos(l.total)}, semana ${rangoSemana(l)})?\n\n` +
      'Sus comisiones vuelven a quedar pendientes' + (l.expense_id ? ' y se borra el gasto registrado.' : '.')
    if (!window.confirm(msg)) return
    setError(null)
    const res = await apiFetch(`/admin/liquidaciones/${l.id}/anular`, apiKey, { method: 'POST' })
    if (!res.ok) { setError(await errorDe(res)); return }
    onCambio()
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={filtroVendedor}
          onChange={e => setFiltroVendedor(e.target.value)}
          className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm"
        >
          <option value="">Todos los vendedores</option>
          {vendedores.map(([id, nombre]) => <option key={id} value={id}>{nombre}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm text-gray-600">
          <input type="checkbox" checked={incluirAnuladas} onChange={e => setIncluirAnuladas(e.target.checked)} />
          Mostrar anuladas
        </label>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {loading ? (
        <p className="text-sm text-gray-400">Cargando...</p>
      ) : porSemana.length === 0 ? (
        <p className="text-sm text-gray-500">Todavía no hay liquidaciones.</p>
      ) : (
        porSemana.map(([semana, lista]) => {
          const total = lista.filter(l => l.estado === 'confirmada').reduce((s, l) => s + l.total, 0)
          return (
            <div key={semana} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
              <div className="flex items-center justify-between bg-gray-50 px-4 py-2 border-b border-gray-100">
                <h3 className="text-sm font-semibold text-gray-800">Semana del {rangoSemana(lista[0])}</h3>
                <span className="text-sm font-semibold text-emerald-700">{pesos(total)}</span>
              </div>
              <div className="divide-y divide-gray-100">
                {lista.map(l => {
                  const detalle = detalles[l.id]
                  return (
                    <div key={l.id}>
                      <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-sm ${l.estado === 'anulada' ? 'opacity-60' : ''}`}>
                        <button onClick={() => toggleDetalle(l.id)} className="flex items-center gap-1 font-medium text-gray-800 hover:underline">
                          {abierta === l.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {l.vendedor_nombre ?? `Vendedor #${l.vendedor_id}`}
                        </button>
                        <span className="text-gray-500">Pagado {fechaCorta(l.fecha_pago, true)}{l.medio_pago ? ` · ${l.medio_pago}` : ''}</span>
                        {l.estado === 'confirmada' && <span className="text-gray-400">{l.cantidad} comisiones</span>}
                        {l.historica && (
                          <span
                            className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-sky-100 text-sky-700"
                            title="Pago registrado como anterior al sistema, sin gasto asociado"
                          >
                            Histórica
                          </span>
                        )}
                        {l.estado === 'anulada' && (
                          <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-gray-200 text-gray-600">Anulada</span>
                        )}
                        {l.notas && !l.historica && <span className="text-gray-400 truncate max-w-xs" title={l.notas}>{l.notas}</span>}
                        <span className="ml-auto font-semibold text-gray-900">{pesos(l.total)}</span>
                        <button onClick={() => imprimir(l.id)} aria-label="Imprimir comprobante" className="p-1 text-gray-400 hover:text-gray-700">
                          <Printer className="h-4 w-4" />
                        </button>
                        {l.estado === 'confirmada' && (
                          <button onClick={() => anular(l)} className="text-xs text-red-600 hover:underline">Anular</button>
                        )}
                      </div>
                      {abierta === l.id && detalle && (
                        <div className="bg-gray-50 px-4 py-2">
                          {detalle.comisiones && detalle.comisiones.length > 0 ? (
                            <table className="w-full text-xs">
                              <tbody>
                                {detalle.comisiones.map(c => (
                                  <tr key={c.id} className="border-t border-gray-200 first:border-t-0">
                                    <td className="py-1.5">
                                      <span className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${CANAL_COLOR[c.canal]}`}>
                                        {CANAL_LABEL[c.canal]}
                                      </span>
                                    </td>
                                    <td className="py-1.5 text-gray-700">{c.cliente_nombre ?? '—'}</td>
                                    <td className="py-1.5 text-gray-500">{fechaHoraAr(c.created_at)}</td>
                                    <td className="py-1.5 text-right text-gray-500">{pesos(c.base)} · {(c.tasa * 100).toFixed(1)}%</td>
                                    <td className="py-1.5 text-right font-medium text-gray-800">{pesos(c.monto)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          ) : (
                            <p className="text-xs text-gray-500">Sin comisiones asociadas (la liquidación fue anulada).</p>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })
      )}
    </div>
  )
}

// ─── Detalle / ajustes ───────────────────────────────────────────────────────

function TabDetalle({ apiKey, vendedores, version, onCambio }: {
  apiKey: string
  vendedores: VendedorOpcion[]
  version: number
  onCambio: () => void
}) {
  const [filtroVendedor, setFiltroVendedor] = useState('')
  const [comisiones, setComisiones] = useState<ComisionRow[]>([])
  const [loading, setLoading] = useState(true)
  const [agrupar, setAgrupar] = useState(true)
  const [expandidos, setExpandidos] = useState<Set<number>>(new Set())
  const [filtroCanal, setFiltroCanal] = useState<'' | 'mayorista' | 'minorista'>('')
  const [filtroEstado, setFiltroEstado] = useState<'' | 'pendiente' | 'liquidada'>('')
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')
  const [editando, setEditando] = useState<number | null>(null)
  const [editModo, setEditModo] = useState<'monto' | 'tasa'>('monto')
  const [montoInput, setMontoInput] = useState('')
  const [tasaInput, setTasaInput] = useState('')
  const [error, setError] = useState<string | null>(null)
  // Enter guarda y desmonta el input, lo que dispara también el onBlur: esto evita el doble PATCH.
  const guardandoRef = useRef(false)

  const fetchData = useCallback(async () => {
    if (!apiKey) return
    setLoading(true)
    const params = new URLSearchParams()
    if (filtroVendedor) params.set('vendedor_id', filtroVendedor)
    if (filtroCanal) params.set('canal', filtroCanal)
    if (filtroEstado) params.set('estado', filtroEstado)
    if (desde) params.set('desde', desde)
    if (hasta) params.set('hasta', hasta)
    const res = await apiFetch(`/admin/comisiones?${params.toString()}`, apiKey)
    if (res.ok) setComisiones(await res.json())
    setLoading(false)
  }, [apiKey, filtroVendedor, filtroCanal, filtroEstado, desde, hasta])

  useEffect(() => { fetchData() }, [fetchData, version])

  function startEditMonto(c: ComisionRow) {
    setEditando(c.id)
    setEditModo('monto')
    setMontoInput(String(c.monto))
  }

  function startEditTasa(c: ComisionRow) {
    setEditando(c.id)
    setEditModo('tasa')
    setTasaInput((c.tasa * 100).toFixed(2))
  }

  async function guardarEdicion(c: ComisionRow) {
    if (guardandoRef.current) return
    guardandoRef.current = true
    const valor = parseFloat(editModo === 'monto' ? montoInput : tasaInput)
    setEditando(null)
    if (!isNaN(valor)) {
      setError(null)
      const res = await apiFetch(`/admin/comisiones/${c.id}`, apiKey, {
        method: 'PATCH',
        body: JSON.stringify(editModo === 'monto' ? { monto: valor } : { tasa: valor / 100 }),
      })
      if (!res.ok) setError(await errorDe(res))
      onCambio()
    }
    guardandoRef.current = false
  }

  const totalPendiente = comisiones.filter(c => c.estado === 'pendiente').reduce((s, c) => s + c.monto, 0)
  const totalLiquidado = comisiones.filter(c => c.estado === 'liquidada').reduce((s, c) => s + c.monto, 0)

  const grupos = useMemo(() => {
    const m = new Map<number, { id: number; nombre: string; comisiones: ComisionRow[]; base: number; pendiente: number; liquidado: number }>()
    comisiones.forEach(c => {
      let g = m.get(c.vendedor_id)
      if (!g) {
        g = { id: c.vendedor_id, nombre: c.vendedor_nombre ?? `Vendedor #${c.vendedor_id}`, comisiones: [], base: 0, pendiente: 0, liquidado: 0 }
        m.set(c.vendedor_id, g)
      }
      g.comisiones.push(c)
      g.base += c.base
      if (c.estado === 'liquidada') g.liquidado += c.monto
      else g.pendiente += c.monto
    })
    return Array.from(m.values()).sort((a, b) => a.nombre.localeCompare(b.nombre))
  }, [comisiones])

  function toggleGrupo(id: number) {
    setExpandidos(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function renderTasa(c: ComisionRow) {
    const texto = `${(c.tasa * 100).toFixed(1)}%`
    if (editando === c.id && editModo === 'tasa') {
      return (
        <input
          type="number"
          step="0.01"
          autoFocus
          value={tasaInput}
          onChange={e => setTasaInput(e.target.value)}
          onBlur={() => guardarEdicion(c)}
          onKeyDown={e => { if (e.key === 'Enter') guardarEdicion(c) }}
          className="w-20 border border-gray-300 rounded px-2 py-1 text-sm"
        />
      )
    }
    if (c.estado !== 'pendiente') return texto
    return <button onClick={() => startEditTasa(c)} className="hover:underline">{texto}</button>
  }

  function renderMonto(c: ComisionRow) {
    if (editando === c.id && editModo === 'monto') {
      return (
        <input
          type="number"
          step="0.01"
          autoFocus
          value={montoInput}
          onChange={e => setMontoInput(e.target.value)}
          onBlur={() => guardarEdicion(c)}
          onKeyDown={e => { if (e.key === 'Enter') guardarEdicion(c) }}
          className="w-24 border border-gray-300 rounded px-2 py-1 text-sm"
        />
      )
    }
    if (c.estado !== 'pendiente') return pesos(c.monto)
    return <button onClick={() => startEditMonto(c)} className="hover:underline">{pesos(c.monto)}</button>
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 max-w-md">
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <p className="text-xs text-gray-500">Pendiente</p>
          <p className="text-xl font-bold text-amber-600">{pesos(totalPendiente)}</p>
        </div>
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <p className="text-xs text-gray-500">Liquidado</p>
          <p className="text-xl font-bold text-emerald-600">{pesos(totalLiquidado)}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden text-sm">
          {[{ valor: true, label: 'Por vendedor' }, { valor: false, label: 'Lista' }].map(o => (
            <button
              key={o.label}
              onClick={() => setAgrupar(o.valor)}
              aria-pressed={agrupar === o.valor}
              className={`px-3 py-1.5 ${agrupar === o.valor ? 'bg-primary-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
            >
              {o.label}
            </button>
          ))}
        </div>
        <FiltroVendedor vendedores={vendedores} value={filtroVendedor} onChange={setFiltroVendedor} />
        <select
          value={filtroCanal}
          onChange={e => setFiltroCanal(e.target.value as typeof filtroCanal)}
          className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm"
        >
          <option value="">Todos los canales</option>
          <option value="mayorista">Mayorista</option>
          <option value="minorista">Minorista</option>
        </select>
        <select
          value={filtroEstado}
          onChange={e => setFiltroEstado(e.target.value as typeof filtroEstado)}
          className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm"
        >
          <option value="">Todos los estados</option>
          <option value="pendiente">Pendiente</option>
          <option value="liquidada">Liquidada</option>
        </select>
        <label className="text-xs text-gray-500">Desde</label>
        <input type="date" value={desde} onChange={e => setDesde(e.target.value)} className="border border-gray-300 rounded-lg px-2 py-1 text-sm" />
        <label className="text-xs text-gray-500">Hasta</label>
        <input type="date" value={hasta} onChange={e => setHasta(e.target.value)} className="border border-gray-300 rounded-lg px-2 py-1 text-sm" />
      </div>
      <p className="text-xs text-gray-400">Tocá la tasa o el monto de una comisión pendiente para ajustarla. Las liquidadas se editan anulando su liquidación.</p>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {loading && comisiones.length === 0 ? (
        <p className="text-sm text-gray-400">Cargando...</p>
      ) : comisiones.length === 0 ? (
        <p className="text-sm text-gray-500">No hay comisiones para este filtro.</p>
      ) : (
        <div className={`bg-white border border-gray-200 rounded-xl overflow-x-auto ${loading ? 'opacity-60' : ''}`}>
          {agrupar ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50">
                  <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Vendedor</th>
                  <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Comisiones</th>
                  <th className="hidden sm:table-cell text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Vendido</th>
                  <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Pendiente</th>
                  <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Liquidado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {grupos.map(g => {
                  const abierto = expandidos.has(g.id)
                  return (
                    <Fragment key={g.id}>
                      <tr className="hover:bg-gray-50">
                        <td className="px-4 py-3">
                          <button
                            onClick={() => toggleGrupo(g.id)}
                            aria-expanded={abierto}
                            className="flex items-center gap-1 text-left font-medium text-gray-800 hover:underline"
                          >
                            {abierto ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                            {g.nombre}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right text-gray-600">{g.comisiones.length}</td>
                        <td className="hidden sm:table-cell px-4 py-3 text-right text-gray-600">{pesos(g.base)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-amber-600">{pesos(g.pendiente)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-emerald-600">{pesos(g.liquidado)}</td>
                      </tr>
                      {abierto && (
                        <tr>
                          <td colSpan={5} className="bg-gray-50 px-4 py-3">
                            <TablaComisiones
                              apiKey={apiKey}
                              comisiones={g.comisiones}
                              renderTasa={renderTasa}
                              renderMonto={renderMonto}
                              mostrarEstado
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <div className="px-4 py-3">
              <TablaComisiones
                apiKey={apiKey}
                comisiones={comisiones}
                renderTasa={renderTasa}
                renderMonto={renderMonto}
                mostrarVendedor
                mostrarEstado
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
