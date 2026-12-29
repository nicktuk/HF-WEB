"""Borrar una venta web pagada por Mercado Pago (services/sales.py)."""
from datetime import date
from decimal import Decimal

from app.models.catalog_seller import CatalogSeller
from app.models.mp_pending_order import MpPendingOrder
from app.models.product import Product
from app.models.sale import Sale, SaleItem
from app.models.source_website import SourceWebsite
from app.models.stock import StockPurchase
from app.services.sales import SalesService


def test_borrar_venta_mp_devuelve_stock_y_conserva_el_pedido(db):
    web = SourceWebsite(name="web", display_name="Web", base_url="https://example.com")
    vendedor = CatalogSeller(nombre="Web")
    db.add_all([web, vendedor])
    db.flush()
    prod = Product(source_website_id=web.id, slug="p", original_name="Producto")
    db.add(prod)
    db.flush()
    compra = StockPurchase(
        product_id=prod.id, purchase_date=date(2026, 12, 1),
        quantity=5, out_quantity=2, unit_price=Decimal("10"), total_amount=Decimal("50"),
    )
    venta = Sale(customer_name="Ana", seller_id=vendedor.id, total_amount=Decimal("40"))
    db.add_all([compra, venta])
    db.flush()
    db.add(SaleItem(
        sale_id=venta.id, product_id=prod.id, quantity=2, delivered_quantity=2,
        unit_price=Decimal("20"), total_price=Decimal("40"),
    ))
    pedido = MpPendingOrder(
        id="ref-1", name="Ana", phone="11", items=[], amount=Decimal("40"),
        status="completed", sale_id=venta.id, mp_payment_id="999",
    )
    db.add(pedido)
    db.commit()
    venta_id = venta.id

    SalesService(db).delete_sale(venta_id)

    db.expire_all()
    assert db.query(Sale).filter(Sale.id == venta_id).first() is None
    assert compra.out_quantity == 0
    assert pedido.sale_id is None
    assert pedido.status == "completed"
    assert pedido.mp_payment_id == "999"
