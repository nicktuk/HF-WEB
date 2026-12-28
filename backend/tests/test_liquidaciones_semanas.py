"""Semanas de liquidación, en general y por vendedor (services/liquidaciones.py)."""
from datetime import datetime, time, timedelta
from decimal import Decimal

from app.models.catalog_seller import CatalogSeller
from app.models.comercio import Comision, LiquidacionComision
from app.models.sale import Sale
from app.services.comisiones import hoy_ar, lunes_de
from app.services.liquidaciones import listar_semanas


def test_listar_semanas_por_vendedor(db):
    ana, beto = CatalogSeller(nombre="Ana"), CatalogSeller(nombre="Beto")
    db.add_all([ana, beto])
    db.flush()
    lunes = lunes_de(hoy_ar())
    vieja, pasada = lunes - timedelta(weeks=12), lunes - timedelta(weeks=1)

    def comision(vendedor, semana, monto):
        venta = Sale(seller_id=vendedor.id)
        db.add(venta)
        db.flush()
        db.add(Comision(
            vendedor_id=vendedor.id, sale_id=venta.id, base=Decimal("1000"), tasa=Decimal("0.1"),
            monto=Decimal(monto), created_at=datetime.combine(semana + timedelta(days=2), time(15)),
        ))

    comision(ana, vieja, "100")
    comision(ana, pasada, "200")
    comision(beto, pasada, "50")
    db.add(LiquidacionComision(
        vendedor_id=beto.id, semana_desde=pasada, semana_hasta=pasada + timedelta(days=6),
        fecha_pago=lunes, total=Decimal("30"), estado="confirmada",
    ))
    db.flush()

    def por_semana(**kw):
        return {s["semana_desde"]: (s["pendiente_total"], s["liquidado_total"]) for s in listar_semanas(db, **kw)}

    v, p = vieja.isoformat(), pasada.isoformat()
    de_ana, de_beto, todos = por_semana(vendedor_id=ana.id), por_semana(vendedor_id=beto.id), por_semana()
    assert (de_ana[v], de_ana[p]) == ((100, 0), (200, 0))
    assert v not in de_beto and de_beto[p] == (50, 30)
    assert (todos[v], todos[p]) == ((100, 0), (250, 30))
