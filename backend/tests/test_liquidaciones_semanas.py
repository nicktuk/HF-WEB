"""Semanas de liquidación, en general y por vendedor (services/liquidaciones.py)."""
from datetime import date, datetime, time, timedelta
from decimal import Decimal

import pytest

from app.core.exceptions import ValidationError
from app.models.catalog_seller import CatalogSeller
from app.models.comercio import Comision, LiquidacionComision
from app.models.expense import Expense
from app.models.sale import Sale
from app.services.comisiones import hoy_ar, lunes_de
from app.services.liquidaciones import (
    anular_liquidacion,
    liquidar_semana,
    liquidar_semanas,
    listar_semanas,
    resumen_pendientes,
)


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


@pytest.fixture
def pendientes(db):
    """Ana debe dos semanas cerradas y tiene algo en la en curso; Beto, una."""
    ana, beto = CatalogSeller(nombre="Ana"), CatalogSeller(nombre="Beto")
    db.add_all([ana, beto])
    db.flush()
    lunes = lunes_de(hoy_ar())
    vieja, pasada = lunes - timedelta(weeks=12), lunes - timedelta(weeks=1)
    filas = {}
    # Bordes de semana en hora Argentina (UTC-3): lunes 00:00 y domingo 23:59.
    for clave, vendedor, momento, monto in [
        ("vieja", ana, datetime.combine(vieja, time(3)), "100"),
        ("pasada", ana, datetime.combine(lunes, time(2, 59)), "200"),
        ("en_curso", ana, datetime.combine(lunes, time(3)), "999"),
        ("beto", beto, datetime.combine(pasada, time(15)), "50"),
    ]:
        venta = Sale(seller_id=vendedor.id)
        db.add(venta)
        db.flush()
        filas[clave] = Comision(
            vendedor_id=vendedor.id, sale_id=venta.id, base=Decimal("1000"), tasa=Decimal("0.1"),
            monto=Decimal(monto), created_at=momento,
        )
    db.add_all(filas.values())
    db.commit()
    return ana, beto, vieja, pasada, lunes, filas


def _elegido(resumen):
    return [
        {
            "semana_desde": date.fromisoformat(s["semana_desde"]),
            "vendedores": [
                {"vendedor_id": v["vendedor_id"], "comision_ids": [c["id"] for c in v["comisiones"]]}
                for v in s["vendedores"]
            ],
        }
        for s in resumen
    ]


def test_resumen_pendientes_solo_semanas_cerradas(db, pendientes):
    ana, _, vieja, pasada, _, _ = pendientes
    assert [(s["semana_desde"], s["total_pendiente"]) for s in resumen_pendientes(db)] == [
        (vieja.isoformat(), 100), (pasada.isoformat(), 250),
    ]
    assert [s["total_pendiente"] for s in resumen_pendientes(db, vendedor_id=ana.id)] == [100, 200]


def test_liquidar_todo_lo_de_un_vendedor(db, pendientes):
    ana, _, _, _, _, filas = pendientes
    creadas = liquidar_semanas(db, _elegido(resumen_pendientes(db, vendedor_id=ana.id)), medio_pago="Efectivo")

    assert [l["total"] for l in creadas] == [100, 200]
    assert [e.amount for e in db.query(Expense).order_by(Expense.amount)] == [100, 200]
    assert {k: c.estado for k, c in filas.items()} == {
        "vieja": "liquidada", "pasada": "liquidada", "en_curso": "pendiente", "beto": "pendiente",
    }
    # Anular una semana no toca la otra.
    anular_liquidacion(db, creadas[0]["id"])
    assert (filas["vieja"].estado, filas["pasada"].estado) == ("pendiente", "liquidada")
    assert db.query(Expense).count() == 1


@pytest.mark.parametrize("falla", ["ya_liquidada", "en_curso", "repetida"])
def test_liquidar_varias_es_todo_o_nada(db, pendientes, falla):
    ana, _, vieja, pasada, lunes, filas = pendientes
    semanas = _elegido(resumen_pendientes(db, vendedor_id=ana.id))
    previas = 0
    if falla == "ya_liquidada":
        liquidar_semana(db, pasada, [{"vendedor_id": ana.id}])
        previas = 1
    elif falla == "en_curso":
        semanas.append({"semana_desde": lunes, "vendedores": [{"vendedor_id": ana.id}]})
    else:
        semanas.append(semanas[0])

    with pytest.raises(ValidationError):
        liquidar_semanas(db, semanas)
    assert db.query(LiquidacionComision).count() == previas
    assert db.query(Expense).count() == previas
    assert filas["vieja"].estado == "pendiente"
