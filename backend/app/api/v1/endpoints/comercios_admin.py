"""Admin endpoints for comercios: cuentas, vendedores, config y pedidos."""
from typing import Optional
from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, Query, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError

from app.db.session import get_db
from app.core.security import verify_admin
from app.core.phone import normalizar_celular
from app.models.comercio import (
    Comercio,
    ConfiguracionComercio,
    DescuentoTramoComercio,
    PedidoComercio,
    PedidoComercioItem,
)
from app.models.catalog_seller import CatalogSeller
from app.services import comercio_password
from app.services.comercio_auth import hash_password
from app.services import comercio_pedidos, comisiones, liquidaciones, vendedor_dashboard
from app.core.exceptions import AppException

router = APIRouter()

_ESTADOS_COMERCIO = {"activo", "rechazado", "suspendido", "pendiente"}
_ESTADOS_PEDIDO = {"recibido", "confirmado", "preparando", "entregado", "entrega_parcial", "cancelado"}


# ─── Comercios ────────────────────────────────────────────────────────────────

def _comercio_dict(m: Comercio, db: Optional[Session] = None) -> dict:
    d = {
        "id": m.id,
        "nombre": m.nombre,
        "apellido": m.apellido,
        "usuario": m.usuario,
        "celular": m.celular,
        "email": m.email,
        "nombre_local": m.nombre_local,
        "ubicacion_local": m.ubicacion_local,
        "rubro": m.rubro,
        "rubros_interes": m.rubros_interes,
        "estado": m.estado,
        "vendedor_id": m.vendedor_id,
        "vendedor_nombre": m.vendedor.nombre if m.vendedor else None,
        "activado_at": m.activado_at.isoformat() if m.activado_at else None,
        "created_at": m.created_at.isoformat() if m.created_at else None,
        "debe_cambiar_password": bool(m.debe_cambiar_password),
        "modalidad_pago": m.modalidad_pago,
    }
    if db is not None:
        d["semaforo"] = comercio_pedidos.calcular_semaforo(db, m)
    return d


@router.get("/comercios")
async def list_comercios(
    estado: Optional[str] = Query(None),
    vendedor_id: Optional[int] = Query(None),
    search: Optional[str] = Query(None, max_length=100),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    q = db.query(Comercio)
    if estado:
        q = q.filter(Comercio.estado == estado)
    if vendedor_id:
        q = q.filter(Comercio.vendedor_id == vendedor_id)
    if search:
        term = f"%{search}%"
        q = q.filter(or_(
            Comercio.nombre.ilike(term),
            Comercio.apellido.ilike(term),
            Comercio.usuario.ilike(term),
            Comercio.nombre_local.ilike(term),
            Comercio.email.ilike(term),
        ))
    total = q.count()
    items = q.order_by(Comercio.id.desc()).offset((page - 1) * limit).limit(limit).all()
    return {"total": total, "items": [_comercio_dict(m, db) for m in items]}


@router.patch("/comercios/{comercio_id}/estado")
async def update_comercio_estado(
    comercio_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    m = db.query(Comercio).filter(Comercio.id == comercio_id).first()
    if not m:
        raise HTTPException(404, "Comercio no encontrado")
    nuevo = body.get("estado")
    if nuevo not in _ESTADOS_COMERCIO:
        raise HTTPException(400, "Estado inválido")
    m.estado = nuevo
    if nuevo == "activo" and not m.activado_at:
        m.activado_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(m)
    return _comercio_dict(m)


@router.patch("/comercios/{comercio_id}/vendedor")
async def assign_vendedor_to_comercio(
    comercio_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    m = db.query(Comercio).filter(Comercio.id == comercio_id).first()
    if not m:
        raise HTTPException(404, "Comercio no encontrado")
    vendedor_id = body.get("vendedor_id")
    if vendedor_id is not None:
        v = db.query(CatalogSeller).filter(
            CatalogSeller.id == vendedor_id,
            CatalogSeller.activo.is_(True),
            CatalogSeller.es_mayorista.is_(True),
        ).first()
        if not v:
            raise HTTPException(404, "Vendedor no encontrado, inactivo o no es mayorista")
    m.vendedor_id = vendedor_id
    db.flush()
    # La venta de cada pedido se atribuye al vendedor de la cartera: la
    # reasigna, o la crea si faltaba por no tener vendedor.
    comercio_pedidos.sincronizar_ventas_comercio(db, m.id)
    db.commit()
    db.refresh(m)
    return _comercio_dict(m)


@router.post("/comercios/{comercio_id}/asignar-otp")
async def asignar_otp(
    comercio_id: int,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Genera una contraseña temporal (OTP) para un comercio que no puede
    resolver su recupero por mail (sin email registrado). Se devuelve en
    texto plano una sola vez para que el admin se la comunique por WhatsApp;
    el comercio queda forzado a cambiarla en su próximo login."""
    m = db.query(Comercio).filter(Comercio.id == comercio_id).first()
    if not m:
        raise HTTPException(404, "Comercio no encontrado")

    otp = comercio_password.generar_otp()
    m.password_hash = hash_password(otp)
    m.debe_cambiar_password = True
    m.reset_token_hash = None
    m.reset_token_expires_at = None
    db.commit()
    return {"ok": True, "otp": otp}


# ─── Vendedores ─────────────────────────────────────────────────────────────────
# Tabla única (catalog_sellers, ver models/catalog_seller.py): un vendedor de
# venta minorista y uno mayorista son la misma entidad. `es_mayorista=True`
# habilita todo lo de acá abajo (login al portal, cartera, comisiones) sobre
# la misma fila — no hay una segunda tabla ni un link manual entre ambas.
# El endpoint /admin/vendedores-catalogo (catalog_sellers.py) sigue existiendo
# tal cual para los dropdowns de ventas/pedidos/depósitos/compras: son la
# misma tabla, así que un vendedor creado acá ya aparece ahí también.

def _vendedor_dict(v: CatalogSeller) -> dict:
    return {
        "id": v.id,
        "nombre": v.nombre,
        "celular_wa": v.celular,
        "email": v.email,
        "activo": v.activo,
        "es_mayorista": bool(v.es_mayorista),
        "usuario": v.usuario,
        "tiene_credenciales": bool(v.usuario and v.password_hash),
        "debe_cambiar_password": bool(v.debe_cambiar_password),
        "comision_mayorista_nuevo_porcentaje": float(v.comision_mayorista_nuevo_porcentaje) if v.comision_mayorista_nuevo_porcentaje is not None else None,
        "comision_mayorista_recompra_porcentaje": float(v.comision_mayorista_recompra_porcentaje) if v.comision_mayorista_recompra_porcentaje is not None else None,
        "es_dueno": bool(v.es_dueno),
    }


@router.get("/vendedores")
async def list_vendedores(
    activo: Optional[bool] = Query(None),
    es_mayorista: Optional[bool] = Query(None),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    q = db.query(CatalogSeller).filter(CatalogSeller.nombre != "Web")
    if activo is not None:
        q = q.filter(CatalogSeller.activo.is_(activo))
    if es_mayorista is not None:
        q = q.filter(CatalogSeller.es_mayorista.is_(es_mayorista))
    return [_vendedor_dict(v) for v in q.order_by(CatalogSeller.nombre).all()]


@router.post("/vendedores")
async def create_vendedor(
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    nombre = (body.get("nombre") or "").strip()
    if not nombre:
        raise HTTPException(400, "nombre es obligatorio")
    if db.query(CatalogSeller).filter(CatalogSeller.nombre == nombre).first():
        raise HTTPException(409, "Ya existe un vendedor con ese nombre")
    celular = (body.get("celular_wa") or "").strip() or None
    v = CatalogSeller(
        nombre=nombre,
        celular=celular,
        celular_normalizado=normalizar_celular(celular) if celular else None,
        email=body.get("email") or None,
        es_mayorista=bool(body.get("es_mayorista")),
        bot_habilitado=True,
        activo=True,
        comision_mayorista_nuevo_porcentaje=body.get("comision_mayorista_nuevo_porcentaje"),
        comision_mayorista_recompra_porcentaje=body.get("comision_mayorista_recompra_porcentaje"),
        es_dueno=bool(body.get("es_dueno")),
    )
    db.add(v)
    db.commit()
    db.refresh(v)
    return _vendedor_dict(v)


@router.patch("/vendedores/{vendedor_id}")
async def update_vendedor(
    vendedor_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    v = db.query(CatalogSeller).filter(CatalogSeller.id == vendedor_id).first()
    if not v:
        raise HTTPException(404, "Vendedor no encontrado")
    if body.get("nombre"):
        v.nombre = body["nombre"].strip()
    if body.get("celular_wa"):
        celular = body["celular_wa"].strip()
        v.celular = celular
        v.celular_normalizado = normalizar_celular(celular) if celular else None
    if "email" in body:
        v.email = body["email"] or None
    if "activo" in body:
        v.activo = bool(body["activo"])
    if "es_mayorista" in body:
        v.es_mayorista = bool(body["es_mayorista"])
    if "comision_mayorista_nuevo_porcentaje" in body:
        v.comision_mayorista_nuevo_porcentaje = body["comision_mayorista_nuevo_porcentaje"]
    if "comision_mayorista_recompra_porcentaje" in body:
        v.comision_mayorista_recompra_porcentaje = body["comision_mayorista_recompra_porcentaje"]
    if "es_dueno" in body:
        es_dueno = bool(body["es_dueno"])
        if es_dueno and not v.es_dueno:
            # Pasa a dueño: sus comisiones sin liquidar dejan de corresponder.
            comisiones.descartar_comisiones_pendientes(db, v.id)
        v.es_dueno = es_dueno
    db.commit()
    db.refresh(v)
    return _vendedor_dict(v)


@router.delete("/vendedores/{vendedor_id}")
async def deactivate_vendedor(
    vendedor_id: int,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    v = db.query(CatalogSeller).filter(CatalogSeller.id == vendedor_id).first()
    if not v:
        raise HTTPException(404, "Vendedor no encontrado")
    v.activo = False
    db.commit()
    return {"ok": True}


@router.post("/vendedores/{vendedor_id}/asignar-credenciales")
async def asignar_credenciales_vendedor(
    vendedor_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Asigna (o reasigna) el usuario y una contraseña temporal (OTP) para que
    el vendedor pueda entrar al portal por primera vez. Se devuelve la OTP en
    texto plano una sola vez para que el admin se la comunique por WhatsApp;
    el vendedor queda forzado a cambiarla en su próximo login. Si ya tenía un
    usuario asignado y no se manda uno nuevo, conserva el actual. No toca
    es_mayorista: el portal es para todos los vendedores y sólo muestra lo
    mayorista a los que lo son."""
    v = db.query(CatalogSeller).filter(CatalogSeller.id == vendedor_id).first()
    if not v:
        raise HTTPException(404, "Vendedor no encontrado")

    usuario = (body.get("usuario") or v.usuario or "").strip().lower()
    if not usuario:
        raise HTTPException(400, "usuario es obligatorio")

    v.usuario = usuario
    otp = comercio_password.generar_otp()
    v.password_hash = hash_password(otp)
    v.debe_cambiar_password = True
    v.reset_token_hash = None
    v.reset_token_expires_at = None

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Ese usuario ya está en uso. Elegí otro.")

    return {"ok": True, "usuario": usuario, "otp": otp}


# ─── Prospectos ──────────────────────────────────────────────────────────────

@router.get("/prospectos")
async def list_prospectos(
    vendedor_id: Optional[int] = Query(None),
    estado: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Cartera de prospección de todos los vendedores (comercios visitados
    que todavía no son clientes), para verla sin depender de cada vendedor."""
    return vendedor_dashboard.listar_prospectos_admin(db, vendedor_id=vendedor_id, estado=estado)


# ─── Configuración ─────────────────────────────────────────────────────────────

def _config_dict(cfg: ConfiguracionComercio) -> dict:
    return {
        "redondeo": int(cfg.redondeo),
        "monto_minimo_pedido": float(cfg.monto_minimo_pedido),
        "semaforo_dias_amarillo": int(cfg.semaforo_dias_amarillo),
        "semaforo_dias_rojo": int(cfg.semaforo_dias_rojo),
        "comision_mayorista_nuevo_porcentaje": float(cfg.comision_mayorista_nuevo_porcentaje),
        "comision_mayorista_recompra_porcentaje": float(cfg.comision_mayorista_recompra_porcentaje),
    }


@router.get("/comercios/config")
async def get_comercio_config(
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    cfg = db.query(ConfiguracionComercio).first()
    if not cfg:
        raise HTTPException(404, "Configuración no encontrada")
    return _config_dict(cfg)


@router.patch("/comercios/config")
async def update_comercio_config(
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    cfg = db.query(ConfiguracionComercio).first()
    if not cfg:
        raise HTTPException(404, "Configuración no encontrada")
    if "redondeo" in body:
        r = int(body["redondeo"])
        if r < 0:
            raise HTTPException(400, "redondeo debe ser >= 0")
        cfg.redondeo = r
    if "monto_minimo_pedido" in body:
        cfg.monto_minimo_pedido = float(body["monto_minimo_pedido"])
    if "semaforo_dias_amarillo" in body:
        dias = int(body["semaforo_dias_amarillo"])
        if dias < 1:
            raise HTTPException(400, "semaforo_dias_amarillo debe ser >= 1")
        cfg.semaforo_dias_amarillo = dias
    if "semaforo_dias_rojo" in body:
        dias = int(body["semaforo_dias_rojo"])
        if dias < 1:
            raise HTTPException(400, "semaforo_dias_rojo debe ser >= 1")
        cfg.semaforo_dias_rojo = dias
    if cfg.semaforo_dias_rojo <= cfg.semaforo_dias_amarillo:
        raise HTTPException(400, "semaforo_dias_rojo debe ser mayor que semaforo_dias_amarillo")
    for campo in (
        "comision_mayorista_nuevo_porcentaje",
        "comision_mayorista_recompra_porcentaje",
    ):
        if campo in body:
            val = float(body[campo])
            if val < 0 or val > 100:
                raise HTTPException(400, f"{campo} debe estar entre 0 y 100")
            setattr(cfg, campo, val)
    db.commit()
    db.refresh(cfg)
    return _config_dict(cfg)


@router.get("/comercios/config/tramos")
async def get_comercio_tramos(
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    tramos = db.query(DescuentoTramoComercio).order_by(DescuentoTramoComercio.cantidad_minima).all()
    return [
        {"id": t.id, "cantidad_minima": t.cantidad_minima, "descuento_porcentaje": float(t.descuento_porcentaje)}
        for t in tramos
    ]


@router.put("/comercios/config/tramos")
async def set_comercio_tramos(
    body: list[dict],
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Reemplaza toda la matriz cantidad/descuento. Se manda la lista completa cada vez."""
    cantidades_vistas: set[int] = set()
    nuevos: list[DescuentoTramoComercio] = []
    for row in body:
        cantidad = int(row.get("cantidad_minima", 0))
        descuento = float(row.get("descuento_porcentaje", 0))
        if cantidad < 1:
            raise HTTPException(400, "cantidad_minima debe ser >= 1")
        if descuento < 0 or descuento > 100:
            raise HTTPException(400, "descuento_porcentaje debe estar entre 0 y 100")
        if cantidad in cantidades_vistas:
            raise HTTPException(400, f"cantidad_minima {cantidad} está repetida")
        cantidades_vistas.add(cantidad)
        nuevos.append(DescuentoTramoComercio(cantidad_minima=cantidad, descuento_porcentaje=descuento))

    db.query(DescuentoTramoComercio).delete()
    db.add_all(nuevos)
    db.commit()

    tramos = db.query(DescuentoTramoComercio).order_by(DescuentoTramoComercio.cantidad_minima).all()
    return [
        {"id": t.id, "cantidad_minima": t.cantidad_minima, "descuento_porcentaje": float(t.descuento_porcentaje)}
        for t in tramos
    ]


# ─── Pedidos ───────────────────────────────────────────────────────────────────

def _pedido_dict(p: PedidoComercio, with_items: bool = False) -> dict:
    d: dict = {
        "id": p.id,
        "comercio_id": p.comercio_id,
        "comercio_nombre": f"{p.comercio.nombre} {p.comercio.apellido}" if p.comercio else None,
        "comercio_local": p.comercio.nombre_local if p.comercio else None,
        "vendedor_nombre": p.vendedor_nombre,
        "vendedor_celular_wa": p.vendedor_celular_wa,
        "estado": p.estado,
        "total": float(p.total),
        "notas": p.notas,
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "estado_pago": p.estado_pago,
        "metodo_pago": p.metodo_pago,
        "fecha_pago": p.fecha_pago.isoformat() if p.fecha_pago else None,
        "foto_entrega_url": p.foto_entrega_url,
        "fecha_reserva_hasta": p.fecha_reserva_hasta.isoformat() if p.fecha_reserva_hasta else None,
        "cancelado_por_vencimiento": bool(p.cancelado_por_vencimiento),
        "comision_porcentaje_manual": float(p.comision_porcentaje_manual) if p.comision_porcentaje_manual is not None else None,
        "comision_monto_manual": float(p.comision_monto_manual) if p.comision_monto_manual is not None else None,
        "comision": (
            {
                "monto": float(p.comision.monto),
                "tasa": float(p.comision.tasa),
                "estado": p.comision.estado,
            }
            if p.comision else None
        ),
        "venta_id": p.venta.id if p.venta else None,
        # El pedido debería contar como venta pero el comercio no tiene
        # vendedor asignado a quien atribuirla.
        "venta_sin_vendedor": (
            p.venta is None
            and comercio_pedidos.lleva_venta(p)
            and (p.comercio is None or p.comercio.vendedor_id is None)
        ),
    }
    if with_items:
        d["items"] = [
            {
                "id": i.id,
                "nombre_producto": i.nombre_producto,
                "cantidad": i.cantidad,
                "cantidad_entregada": i.cantidad_entregada,
                "precio_unitario": float(i.precio_unitario),
                "precio_original": float(i.precio_original) if i.precio_original else None,
                "subtotal": float(i.subtotal),
            }
            for i in p.items
        ]
        nombres = {i.id: i.nombre_producto for i in p.items}
        d["entregas"] = [
            {
                "id": e.id,
                "fecha": e.fecha.isoformat(),
                "foto_url": e.foto_url,
                "origen": e.origen,
                "items": [
                    {
                        "pedido_item_id": ei.pedido_item_id,
                        "nombre_producto": nombres.get(ei.pedido_item_id),
                        "cantidad": ei.cantidad,
                    }
                    for ei in e.items
                ],
            }
            for e in p.entregas
        ]
    return d


@router.get("/comercios/pedidos")
async def list_pedidos_comercios(
    estado: Optional[str] = Query(None),
    comercio_id: Optional[int] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    q = db.query(PedidoComercio)
    if estado:
        q = q.filter(PedidoComercio.estado == estado)
    if comercio_id:
        q = q.filter(PedidoComercio.comercio_id == comercio_id)
    total = q.count()
    items = q.order_by(PedidoComercio.id.desc()).offset((page - 1) * limit).limit(limit).all()
    return {"total": total, "items": [_pedido_dict(p) for p in items]}


@router.get("/comercios/pedidos/generar-ventas")
async def preview_generar_ventas_pedidos(
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Pedidos existentes que cuentan como venta y todavía no la tienen
    (anteriores a la venta espejo): los que se van a generar y los que no se
    pueden por no tener vendedor asignado el comercio."""
    return comercio_pedidos.preview_generar_ventas(db)


@router.post("/comercios/pedidos/generar-ventas")
async def generar_ventas_pedidos(
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Genera la venta de los pedidos existentes que no la tienen, con la
    fecha original del pedido y sin tocar stock. Idempotente."""
    return comercio_pedidos.generar_ventas_pendientes(db)


@router.get("/comercios/pedidos/{pedido_id}")
async def get_pedido_comercio(
    pedido_id: int,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    p = db.query(PedidoComercio).filter(PedidoComercio.id == pedido_id).first()
    if not p:
        raise HTTPException(404, "Pedido no encontrado")
    return _pedido_dict(p, with_items=True)


@router.patch("/comercios/pedidos/{pedido_id}/estado")
async def update_pedido_estado(
    pedido_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Cambio de estado manual. 'entregado' entrega todo lo pendiente
    (descuenta stock); salir de un estado de entrega o cancelar devuelve lo
    entregado; 'entrega_parcial' no se elige a mano (va por /entregar).
    Ver comercio_pedidos.cambiar_estado."""
    nuevo = body.get("estado")
    if nuevo not in _ESTADOS_PEDIDO:
        raise HTTPException(400, "Estado inválido")
    try:
        p = comercio_pedidos.cambiar_estado(db, pedido_id, nuevo)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)
    return _pedido_dict(p)


@router.post("/comercios/pedidos/{pedido_id}/pago")
async def registrar_pago_pedido(
    pedido_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Registra el pago del pedido (efectivo|transferencia) y dispara el
    cálculo de la comisión del vendedor de la cartera."""
    metodo_pago = body.get("metodo_pago")
    try:
        pedido = comercio_pedidos.registrar_pago(db, pedido_id, metodo_pago)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)
    return _pedido_dict(pedido, with_items=True)


@router.patch("/comercios/pedidos/{pedido_id}/comision-manual")
async def set_comision_manual_pedido(
    pedido_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Carga (o quita) el override manual de comisión de un pedido: por %
    (`porcentaje`), por monto fijo (`monto`) o `automatica: true` para volver
    a la tasa configurada en el admin. A lo sumo uno de porcentaje/monto.
    Si el pedido ya está pagado, recalcula la comisión al toque (mientras
    siga pendiente)."""
    p = db.query(PedidoComercio).filter(PedidoComercio.id == pedido_id).first()
    if not p:
        raise HTTPException(404, "Pedido no encontrado")

    porcentaje = body.get("porcentaje")
    monto = body.get("monto")
    automatica = body.get("automatica")
    if porcentaje is not None and monto is not None:
        raise HTTPException(422, "La comisión se carga por % o por monto, no ambos")

    if automatica:
        p.comision_porcentaje_manual = None
        p.comision_monto_manual = None
    elif monto is not None:
        p.comision_monto_manual = monto
        p.comision_porcentaje_manual = None
    elif porcentaje is not None:
        p.comision_porcentaje_manual = porcentaje
        p.comision_monto_manual = None

    comercio_pedidos.sincronizar_comision_pedido(db, p)
    db.commit()
    db.refresh(p)
    return _pedido_dict(p, with_items=True)


@router.post("/comercios/pedidos/{pedido_id}/entregar")
async def entregar_pedido(
    pedido_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Registra una entrega total o parcial. Body:
    { foto_entrega_url: str, entregas: { "<item_id>": cantidad_entregada_acumulada } }
    La foto es obligatoria. Descuenta stock físico por la diferencia contra
    lo ya entregado antes."""
    foto_entrega_url = body.get("foto_entrega_url")
    entregas_raw = body.get("entregas") or {}
    try:
        entregas = {int(k): int(v) for k, v in entregas_raw.items()}
    except (TypeError, ValueError):
        raise HTTPException(422, "'entregas' debe mapear item_id a cantidad entregada.")

    try:
        pedido = comercio_pedidos.entregar_pedido(db, pedido_id, foto_entrega_url, entregas)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)
    return _pedido_dict(pedido, with_items=True)


@router.post("/comercios/pedidos/autocancelar-vencidos")
async def autocancelar_pedidos_vencidos(
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Cancela los pedidos confirmados y sin pagar cuya ventana de reserva de
    48hs venció, y aplica la regla de 2 rechazos (modalidad_pago=anticipado).
    Idempotente — pensado para que un workflow de n8n (o cualquier scheduler
    externo) lo llame periódicamente; hoy no hay nada en el backend que lo
    dispare solo."""
    cancelados = comercio_pedidos.autocancelar_vencidos(db)
    return {"cancelados": cancelados}


# ─── Semáforo y ventas reportadas ───────────────────────────────────────────────

@router.get("/comercios/{comercio_id}/semaforo")
async def get_comercio_semaforo(
    comercio_id: int,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    m = db.query(Comercio).filter(Comercio.id == comercio_id).first()
    if not m:
        raise HTTPException(404, "Comercio no encontrado")
    return comercio_pedidos.calcular_semaforo(db, m)


@router.post("/comercios/{comercio_id}/venta-reportada")
async def registrar_venta_reportada(
    comercio_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Registra una venta de reventa reportada por el comercio/vendedor
    (información complementaria; no participa del cálculo del semáforo)."""
    try:
        unidades = int(body.get("unidades_vendidas_desde_ultima"))
    except (TypeError, ValueError):
        raise HTTPException(422, "unidades_vendidas_desde_ultima es obligatorio y debe ser un entero.")
    fecha_raw = body.get("fecha")
    try:
        fecha = date.fromisoformat(fecha_raw) if fecha_raw else date.today()
    except ValueError:
        raise HTTPException(422, "fecha debe tener formato YYYY-MM-DD.")
    producto_id = body.get("producto_id")

    try:
        venta = comercio_pedidos.registrar_venta_reportada(
            db, comercio_id, unidades, fecha, producto_id=producto_id,
        )
    except AppException as e:
        raise HTTPException(e.status_code, e.message)
    return {
        "id": venta.id,
        "comercio_id": venta.comercio_id,
        "producto_id": venta.producto_id,
        "unidades_vendidas_desde_ultima": venta.unidades_vendidas_desde_ultima,
        "fecha": venta.fecha.isoformat(),
    }


# ─── Comisiones (mayorista + minorista) ─────────────────────────────────────

@router.get("/comisiones")
async def list_comisiones(
    vendedor_id: Optional[int] = Query(None),
    estado: Optional[str] = Query(None),
    canal: Optional[str] = Query(None),
    desde: Optional[date] = Query(None),
    hasta: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    return comisiones.listar_comisiones(
        db, vendedor_id=vendedor_id, estado=estado, canal=canal, desde=desde, hasta=hasta
    )


@router.patch("/comisiones/{comision_id}")
async def update_comision(
    comision_id: int,
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Edición manual de una comisión pendiente (cualquier canal): tasa y/o
    monto. El estado se maneja desde las liquidaciones semanales."""
    try:
        return comisiones.editar_comision(db, comision_id, body)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)


@router.get("/ventas-minoristas/pendientes-comision")
async def list_ventas_minoristas_pendientes_comision(
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Ventas minoristas pagadas, con vendedor vinculado, sin comisión
    generada todavía — para decidir caso por caso si corresponde generarla."""
    return comisiones.listar_ventas_minoristas_pendientes_comision(db)


@router.post("/ventas-minoristas/{sale_id}/generar-comision")
async def generar_comision_minorista(
    sale_id: int,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    try:
        return comisiones.generar_comision_minorista(db, sale_id)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)


@router.post("/ventas-minoristas/generar-comisiones-pendientes")
async def generar_comisiones_pendientes(
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Backfill masivo: genera de una la comisión de todas las ventas
    minoristas pagadas que todavía no la tienen."""
    return comisiones.generar_comisiones_pendientes(db)


# ─── Liquidaciones semanales de comisiones ───────────────────────────────────

@router.get("/liquidaciones/semanas")
async def list_semanas_liquidacion(
    cantidad: int = Query(8, ge=1, le=52),
    vendedor_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Últimas semanas (lunes a domingo) más las anteriores que todavía
    tienen comisiones pendientes, con pendiente y liquidado de cada una."""
    return liquidaciones.listar_semanas(db, cantidad=cantidad, vendedor_id=vendedor_id)


@router.get("/liquidaciones/semana")
async def get_semana_liquidacion(
    desde: date = Query(..., description="Lunes de la semana"),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    try:
        return liquidaciones.resumen_semana(db, desde)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)


@router.post("/liquidaciones", status_code=201)
async def create_liquidaciones(
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Liquida una semana cerrada para uno o varios vendedores en una sola
    transacción. Body: {semana_desde, vendedores: [{vendedor_id,
    comision_ids?}], fecha_pago?, medio_pago?, notas?, registrar_gasto?}."""
    try:
        semana_desde = date.fromisoformat(body["semana_desde"])
        fecha_pago = date.fromisoformat(body["fecha_pago"]) if body.get("fecha_pago") else None
        vendedores = body.get("vendedores") or []
        if not isinstance(vendedores, list) or any("vendedor_id" not in v for v in vendedores):
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise HTTPException(422, "Body inválido: semana_desde (YYYY-MM-DD) y vendedores [{vendedor_id}] son obligatorios.")
    try:
        return liquidaciones.liquidar_semana(
            db,
            semana_desde,
            vendedores,
            fecha_pago=fecha_pago,
            medio_pago=body.get("medio_pago"),
            notas=body.get("notas"),
            registrar_gasto=bool(body.get("registrar_gasto", True)),
        )
    except AppException as e:
        db.rollback()
        raise HTTPException(e.status_code, e.message)


@router.get("/liquidaciones/pendientes")
async def get_liquidaciones_pendientes(
    vendedor_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Todas las comisiones pendientes de semanas cerradas, por semana y vendedor."""
    return liquidaciones.resumen_pendientes(db, vendedor_id=vendedor_id)


@router.post("/liquidaciones/varias", status_code=201)
async def create_liquidaciones_varias(
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Liquida varias semanas cerradas en una sola transacción (todo o nada).
    Body: {semanas: [{semana_desde, vendedores: [{vendedor_id,
    comision_ids?}]}], fecha_pago?, medio_pago?, notas?, registrar_gasto?}."""
    try:
        fecha_pago = date.fromisoformat(body["fecha_pago"]) if body.get("fecha_pago") else None
        semanas = [
            {"semana_desde": date.fromisoformat(s["semana_desde"]), "vendedores": s["vendedores"]}
            for s in body["semanas"]
        ]
        if any(not isinstance(s["vendedores"], list) or any("vendedor_id" not in v for v in s["vendedores"]) for s in semanas):
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise HTTPException(422, "Body inválido: semanas [{semana_desde (YYYY-MM-DD), vendedores [{vendedor_id}]}] es obligatorio.")
    try:
        return liquidaciones.liquidar_semanas(
            db,
            semanas,
            fecha_pago=fecha_pago,
            medio_pago=body.get("medio_pago"),
            notas=body.get("notas"),
            registrar_gasto=bool(body.get("registrar_gasto", True)),
        )
    except AppException as e:
        db.rollback()
        raise HTTPException(e.status_code, e.message)


@router.get("/liquidaciones/pagos-anteriores")
async def preview_pagos_anteriores(
    hasta: date = Query(..., description="Domingo de corte"),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Vista previa: comisiones pendientes hasta `hasta` que se marcarían
    como ya pagadas."""
    try:
        return liquidaciones.resumen_pagos_anteriores(db, hasta)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)


@router.post("/liquidaciones/pagos-anteriores", status_code=201)
async def create_pagos_anteriores(
    body: dict,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Registra como ya pagadas (liquidaciones históricas, sin gasto) todas
    las comisiones pendientes hasta el domingo `hasta`. Body: {hasta}."""
    try:
        hasta = date.fromisoformat(body["hasta"])
    except (KeyError, TypeError, ValueError):
        raise HTTPException(422, "Body inválido: hasta (YYYY-MM-DD) es obligatorio.")
    try:
        return liquidaciones.registrar_pagos_anteriores(db, hasta)
    except AppException as e:
        db.rollback()
        raise HTTPException(e.status_code, e.message)


@router.get("/liquidaciones")
async def list_liquidaciones(
    vendedor_id: Optional[int] = Query(None),
    semana_desde: Optional[date] = Query(None),
    incluir_anuladas: bool = Query(False),
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    return liquidaciones.listar_liquidaciones(
        db, vendedor_id=vendedor_id, semana_desde=semana_desde, incluir_anuladas=incluir_anuladas
    )


@router.get("/liquidaciones/{liquidacion_id}")
async def get_liquidacion(
    liquidacion_id: int,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    try:
        return liquidaciones.obtener_liquidacion(db, liquidacion_id)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)


@router.post("/liquidaciones/{liquidacion_id}/anular")
async def anular_liquidacion(
    liquidacion_id: int,
    db: Session = Depends(get_db),
    _: bool = Depends(verify_admin),
):
    """Devuelve las comisiones a pendiente y borra el gasto asociado."""
    try:
        return liquidaciones.anular_liquidacion(db, liquidacion_id)
    except AppException as e:
        raise HTTPException(e.status_code, e.message)
