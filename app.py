import os
import json
import shutil
import sqlite3
import secrets
import difflib
from datetime import datetime
from flask import Flask, request, jsonify, send_from_directory, send_file

# ==================== APP & DATABASE SETUP ====================
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "shop_pos.db")

app = Flask(__name__, static_folder=BASE_DIR, static_url_path="")


def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def today_str():
    return datetime.now().strftime("%Y-%m-%d")


def init_db():
    with get_conn() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                shop_name TEXT NOT NULL DEFAULT 'SHOP POS',
                shop_phone TEXT NOT NULL DEFAULT '',
                shop_email TEXT NOT NULL DEFAULT '',
                currency_sign TEXT NOT NULL DEFAULT '$',
                currency_pos TEXT NOT NULL DEFAULT 'before',
                date_format TEXT NOT NULL DEFAULT 'YYYY-MM-DD',
                shop_address TEXT NOT NULL DEFAULT '',
                shop_city TEXT NOT NULL DEFAULT '',
                shop_state TEXT NOT NULL DEFAULT '',
                shop_zip TEXT NOT NULL DEFAULT '',
                shop_country TEXT NOT NULL DEFAULT '',
                receipt_printer_name TEXT NOT NULL DEFAULT '',
                receipt_size TEXT NOT NULL DEFAULT '80mm',
                sticker_printer_name TEXT NOT NULL DEFAULT '',
                sticker_size TEXT NOT NULL DEFAULT '50x25',
                sticker_price TEXT NOT NULL DEFAULT '1',
                shop_logo TEXT NOT NULL DEFAULT ''
            );

            INSERT OR IGNORE INTO settings (id) VALUES (1);

            CREATE TABLE IF NOT EXISTS categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                barcode TEXT NOT NULL UNIQUE,
                category_id INTEGER,
                name TEXT NOT NULL,
                unit TEXT NOT NULL DEFAULT 'pcs',
                buy_price REAL NOT NULL DEFAULT 0,
                sell_price REAL NOT NULL DEFAULT 0,
                stock REAL NOT NULL DEFAULT 0,
                expiry_date TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS sales (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                buyer_name TEXT NOT NULL DEFAULT 'Walk-in Customer',
                subtotal REAL NOT NULL DEFAULT 0,
                discount_pct REAL NOT NULL DEFAULT 0,
                discount_amt REAL NOT NULL DEFAULT 0,
                total REAL NOT NULL DEFAULT 0,
                paid REAL NOT NULL DEFAULT 0,
                change_amt REAL NOT NULL DEFAULT 0,
                payment_method TEXT NOT NULL DEFAULT 'cash',
                sale_date TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sale_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sale_id INTEGER NOT NULL,
                product_id INTEGER,
                product_name TEXT NOT NULL,
                qty REAL NOT NULL DEFAULT 0,
                returned_qty REAL NOT NULL DEFAULT 0,
                unit_price REAL NOT NULL DEFAULT 0,
                line_total REAL NOT NULL DEFAULT 0,
                FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
                FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS returns_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                invoice_id TEXT NOT NULL DEFAULT '',
                product_id INTEGER,
                product_name TEXT NOT NULL,
                qty REAL NOT NULL DEFAULT 0,
                discount_pct REAL NOT NULL DEFAULT 0,
                refund REAL NOT NULL DEFAULT 0,
                return_date TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS expenses (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                amount REAL NOT NULL DEFAULT 0,
                method TEXT NOT NULL DEFAULT 'cash',
                note TEXT NOT NULL DEFAULT '',
                entry_date TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS other_income (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                amount REAL NOT NULL DEFAULT 0,
                method TEXT NOT NULL DEFAULT 'cash',
                note TEXT NOT NULL DEFAULT '',
                entry_date TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS discarded_stock (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_id INTEGER,
                product_name TEXT NOT NULL,
                qty REAL NOT NULL DEFAULT 0,
                reason TEXT NOT NULL DEFAULT 'Expired',
                entry_date TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS held_bills (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                label TEXT NOT NULL,
                cart_json TEXT NOT NULL,
                discount_pct REAL NOT NULL DEFAULT 0,
                pay_method TEXT NOT NULL DEFAULT 'cash',
                paid_amt REAL NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
        """)


init_db()


# ==================== DICTIONARY / TYPO CORRECTION ====================
WORD_CORRECTION_DICT = {
    "cofee": "Coffee",
    "coffe": "Coffee",
    "koffee": "Coffee",
    "teaa": "Tea",
    "suger": "Sugar",
    "shugar": "Sugar",
    "milkk": "Milk",
    "yogert": "Yogurt",
    "yoghurt": "Yogurt",
    "yogurt": "Yogurt",
    "buter": "Butter",
    "cheeze": "Cheese",
    "chocolat": "Chocolate",
    "choclate": "Chocolate",
    "chocklate": "Chocolate",
    "bisuit": "Biscuit",
    "biscit": "Biscuit",
    "buiscit": "Biscuit",
    "bisket": "Biscuit",
    "shampo": "Shampoo",
    "shampoo": "Shampoo",
    "sope": "Soap",
    "tootpaste": "Toothpaste",
    "toothpast": "Toothpaste",
    "tomatos": "Tomatoes",
    "potatos": "Potatoes",
    "onions": "Onions",
    "chiken": "Chicken",
    "chickn": "Chicken",
    "muton": "Mutton",
    "beaf": "Beef",
    "bred": "Bread",
    "riice": "Rice",
    "flaur": "Flour",
    "floar": "Flour",
    "batery": "Battery",
    "battry": "Battery",
    "chargar": "Charger",
    "cabble": "Cable",
    "cabel": "Cable",
    "earfones": "Earphones",
    "headfones": "Headphones"
}

KNOWN_VOCABULARY = sorted(set(WORD_CORRECTION_DICT.values()))


def normalize_spaces(text):
    return " ".join(str(text or "").strip().split())


def correct_word_token(token):
    if not token or not token.isalpha():
        return token
    low = token.lower()
    if low in WORD_CORRECTION_DICT:
        corrected = WORD_CORRECTION_DICT[low]
        if token.isupper():
            return corrected.upper()
        if token[0].isupper():
            return corrected.capitalize()
        return corrected.lower()

    if len(low) >= 4:
        matches = difflib.get_close_matches(low, [w.lower() for w in KNOWN_VOCABULARY], n=1, cutoff=0.84)
        if matches:
            matched_lower = matches[0]
            canonical = next((w for w in KNOWN_VOCABULARY if w.lower() == matched_lower), matched_lower)
            if token.isupper():
                return canonical.upper()
            if token[0].isupper():
                return canonical.capitalize()
            return canonical.lower()

    return token


def dictionary_correct_text(text, uppercase=False, existing_names=None):
    cleaned = normalize_spaces(text)
    if not cleaned:
        return ""

    words = cleaned.split(" ")
    corrected_words = [correct_word_token(w) for w in words]
    result = " ".join(corrected_words)

    if existing_names:
        norm_res = " ".join(result.lower().split())
        if len(norm_res) >= 4:
            candidates = {
                " ".join(str(n).lower().split()): normalize_spaces(n)
                for n in existing_names
                if n and str(n).strip()
            }
            close = difflib.get_close_matches(norm_res, list(candidates.keys()), n=1, cutoff=0.88)
            if close:
                result = candidates[close[0]]

    if uppercase:
        return result.upper()
    return result


# ==================== STATIC PAGES ====================
@app.route("/")
@app.route("/index.html")
def serve_index():
    return send_from_directory(BASE_DIR, "index.html")


@app.route("/<path:filename>")
def serve_static(filename):
    full_path = os.path.join(BASE_DIR, filename)
    if os.path.isfile(full_path):
        return send_from_directory(BASE_DIR, filename)
    return jsonify({"error": "Not found"}), 404


# ==================== SETTINGS & BACKUP / RESTORE ====================
@app.route("/api/settings", methods=["GET", "POST"])
def api_settings():
    with get_conn() as conn:
        if request.method == "GET":
            row = conn.execute("SELECT * FROM settings WHERE id = 1").fetchone()
            return jsonify(dict(row) if row else {})

        data = request.get_json(silent=True) or {}
        fields = [
            "shop_name", "shop_phone", "shop_email", "currency_sign", "currency_pos",
            "date_format", "shop_address", "shop_city", "shop_state", "shop_zip",
            "shop_country", "receipt_printer_name", "receipt_size",
            "sticker_printer_name", "sticker_size", "sticker_price", "shop_logo"
        ]
        current = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())
        for f in fields:
            if f in data and data[f] is not None:
                current[f] = str(data[f])

        conn.execute("""
            UPDATE settings SET
                shop_name = ?, shop_phone = ?, shop_email = ?, currency_sign = ?,
                currency_pos = ?, date_format = ?, shop_address = ?, shop_city = ?,
                shop_state = ?, shop_zip = ?, shop_country = ?, receipt_printer_name = ?,
                receipt_size = ?, sticker_printer_name = ?, sticker_size = ?,
                sticker_price = ?, shop_logo = ?
            WHERE id = 1
        """, [current[f] for f in fields])
        conn.commit()
        return jsonify({"message": "Settings saved", "settings": current})


@app.route("/api/backup", methods=["GET"])
def api_backup_download():
    if not os.path.exists(DB_PATH):
        init_db()
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    return send_file(DB_PATH, as_attachment=True, download_name=f"shop_pos_backup_{stamp}.db")


@app.route("/api/backup/restore", methods=["POST"])
@app.route("/api/restore", methods=["POST"])
def api_backup_restore():
    uploaded = request.files.get("file") or request.files.get("backup")
    if not uploaded or not uploaded.filename:
        return jsonify({"error": "No backup file selected."}), 400

    filename = uploaded.filename.lower()
    raw_bytes = uploaded.read()
    if not raw_bytes:
        return jsonify({"error": "Uploaded backup file is empty."}), 400

    if filename.endswith(".sql"):
        try:
            sql_text = raw_bytes.decode("utf-8", errors="replace")
            if not os.path.exists(DB_PATH):
                init_db()
            with get_conn() as conn:
                conn.executescript(sql_text)
                conn.commit()
            init_db()
            return jsonify({"message": "SQL backup restored successfully."}), 200
        except Exception as e:
            return jsonify({"error": f"Failed to restore SQL backup: {e}"}), 500

    if not raw_bytes.startswith(b"SQLite format 3"):
        return jsonify({"error": "Invalid backup file format. Please upload a valid .db or .sql backup."}), 400

    tmp_path = f"{DB_PATH}.restore_tmp"
    bak_path = f"{DB_PATH}.pre_restore.bak"
    try:
        with open(tmp_path, "wb") as f:
            f.write(raw_bytes)

        chk_conn = sqlite3.connect(tmp_path)
        integrity = chk_conn.execute("PRAGMA integrity_check;").fetchone()
        chk_conn.close()
        if not integrity or str(integrity[0]).lower() != "ok":
            os.remove(tmp_path)
            return jsonify({"error": "Uploaded SQLite database failed integrity check."}), 400

        if os.path.exists(DB_PATH):
            shutil.copy2(DB_PATH, bak_path)
        shutil.move(tmp_path, DB_PATH)
        init_db()
        return jsonify({"message": "Database backup restored successfully."}), 200
    except Exception as e:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        return jsonify({"error": f"Restore failed: {e}"}), 500


# ==================== CATEGORIES ====================
@app.route("/api/categories", methods=["GET", "POST"])
def api_categories():
    with get_conn() as conn:
        if request.method == "GET":
            rows = conn.execute("""
                SELECT c.*, COUNT(p.id) AS item_count
                FROM categories c
                LEFT JOIN products p ON p.category_id = c.id
                GROUP BY c.id
                ORDER BY c.name ASC
            """).fetchall()
            return jsonify([dict(r) for r in rows])

        data = request.get_json(silent=True) or {}
        existing_cats = [r["name"] for r in conn.execute("SELECT name FROM categories").fetchall()]
        name = dictionary_correct_text(data.get("name") or "", uppercase=True, existing_names=existing_cats)
        description = normalize_spaces(data.get("description") or "")
        if not name:
            return jsonify({"error": "Category name is required"}), 400

        try:
            cur = conn.execute(
                "INSERT INTO categories (name, description, created_at) VALUES (?, ?, ?)",
                (name, description, now_str())
            )
            conn.commit()
            return jsonify({"id": cur.lastrowid, "name": name, "description": description}), 201
        except sqlite3.IntegrityError:
            return jsonify({"error": "Category already exists"}), 409


@app.route("/api/categories/<int:cat_id>", methods=["PUT", "DELETE"])
def api_category_detail(cat_id):
    with get_conn() as conn:
        if request.method == "PUT":
            data = request.get_json(silent=True) or {}
            existing_cats = [
                r["name"] for r in conn.execute("SELECT name FROM categories WHERE id != ?", (cat_id,)).fetchall()
            ]
            name = dictionary_correct_text(data.get("name") or "", uppercase=True, existing_names=existing_cats)
            description = normalize_spaces(data.get("description") or "")
            if not name:
                return jsonify({"error": "Category name is required"}), 400
            try:
                conn.execute(
                    "UPDATE categories SET name = ?, description = ? WHERE id = ?",
                    (name, description, cat_id)
                )
                conn.commit()
                return jsonify({"message": "Category updated"})
            except sqlite3.IntegrityError:
                return jsonify({"error": "Category name already exists"}), 409

        conn.execute("DELETE FROM categories WHERE id = ?", (cat_id,))
        conn.commit()
        return jsonify({"message": "Category deleted"})


# ==================== PRODUCTS, DUPLICATE CHECK & MERGE ====================
def generate_unique_barcode(conn):
    while True:
        code = "".join(str(secrets.randbelow(10)) for _ in range(12))
        exists = conn.execute("SELECT 1 FROM products WHERE barcode = ?", (code,)).fetchone()
        if not exists:
            return code


def find_duplicate_product_db(conn, barcode, name, exclude_id=None):
    norm_barcode = str(barcode or "").strip().lower()
    norm_name = " ".join(str(name or "").strip().lower().split())

    rows = conn.execute("SELECT * FROM products").fetchall()
    for row in rows:
        if exclude_id is not None and int(row["id"]) == int(exclude_id):
            continue
        r_barcode = str(row["barcode"] or "").strip().lower()
        r_name = " ".join(str(row["name"] or "").strip().lower().split())

        barcode_match = bool(norm_barcode and r_barcode and norm_barcode == r_barcode)
        name_match = bool(norm_name and r_name and norm_name == r_name)
        if barcode_match or name_match:
            return dict(row)
    return None


@app.route("/api/products", methods=["GET", "POST"])
def api_products():
    with get_conn() as conn:
        if request.method == "GET":
            rows = conn.execute("""
                SELECT p.*, c.name AS category_name
                FROM products p
                LEFT JOIN categories c ON c.id = p.category_id
                ORDER BY p.id DESC
            """).fetchall()
            return jsonify([dict(r) for r in rows])

        data = request.get_json(silent=True) or {}
        existing_names = [r["name"] for r in conn.execute("SELECT name FROM products").fetchall()]
        name = dictionary_correct_text(data.get("name") or "", uppercase=False, existing_names=existing_names)
        if not name:
            return jsonify({"error": "Product name is required"}), 400

        raw_barcode = str(data.get("barcode") or "").strip()
        cat_raw = data.get("category_id")
        category_id = int(cat_raw) if cat_raw not in (None, "", "null") else None
        unit = str(data.get("unit") or "pcs").strip() or "pcs"
        buy_price = float(data.get("buy_price") or 0)
        sell_price = float(data.get("sell_price") or 0)
        add_stock = float(data.get("stock") or 0)
        expiry_date = str(data.get("expiry_date") or "").strip()

        existing_dup = find_duplicate_product_db(conn, raw_barcode, name)
        if existing_dup:
            old_qty = max(0.0, float(existing_dup.get("stock") or 0))
            old_cost = float(existing_dup.get("buy_price") or 0)
            merged_qty = round(old_qty + max(0.0, add_stock), 4)

            if add_stock > 0 and buy_price > 0:
                merged_buy = round(((old_qty * old_cost) + (add_stock * buy_price)) / merged_qty, 4) if merged_qty > 0 else buy_price
            elif buy_price > 0:
                merged_buy = buy_price
            else:
                merged_buy = old_cost

            merged_sell = sell_price if sell_price > 0 else float(existing_dup.get("sell_price") or 0)
            merged_cat = category_id if category_id is not None else existing_dup.get("category_id")
            merged_unit = unit or str(existing_dup.get("unit") or "pcs")
            merged_exp = expiry_date or str(existing_dup.get("expiry_date") or "")

            conn.execute("""
                UPDATE products
                SET category_id = ?, unit = ?, buy_price = ?, sell_price = ?, stock = ?, expiry_date = ?
                WHERE id = ?
            """, (merged_cat, merged_unit, merged_buy, merged_sell, merged_qty, merged_exp, existing_dup["id"]))
            conn.commit()
            return jsonify({
                "id": existing_dup["id"],
                "barcode": existing_dup["barcode"],
                "name": existing_dup["name"],
                "merged": True,
                "message": f"Duplicate entry merged into existing product '{existing_dup['name']}'"
            }), 200

        barcode = raw_barcode or generate_unique_barcode(conn)

        try:
            cur = conn.execute("""
                INSERT INTO products (barcode, category_id, name, unit, buy_price, sell_price, stock, expiry_date, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (barcode, category_id, name, unit, buy_price, sell_price, add_stock, expiry_date, now_str()))
            conn.commit()
            return jsonify({"id": cur.lastrowid, "barcode": barcode, "name": name, "merged": False}), 201
        except sqlite3.IntegrityError:
            return jsonify({"error": "Barcode already exists"}), 409


@app.route("/api/products/<int:prod_id>", methods=["PUT", "DELETE"])
def api_product_detail(prod_id):
    with get_conn() as conn:
        if request.method == "PUT":
            existing = conn.execute("SELECT * FROM products WHERE id = ?", (prod_id,)).fetchone()
            if not existing:
                return jsonify({"error": "Product not found"}), 404

            data = request.get_json(silent=True) or {}
            other_names = [
                r["name"] for r in conn.execute("SELECT name FROM products WHERE id != ?", (prod_id,)).fetchall()
            ]
            raw_name = data.get("name") if "name" in data else existing["name"]
            name = dictionary_correct_text(raw_name or "", uppercase=False, existing_names=other_names)
            if not name:
                return jsonify({"error": "Product name is required"}), 400

            barcode = str(data.get("barcode") if "barcode" in data else existing["barcode"]).strip() or existing["barcode"]
            dup = find_duplicate_product_db(conn, barcode, name, exclude_id=prod_id)
            if dup:
                return jsonify({
                    "error": f"Duplicate product not allowed: '{dup['name']}' ({dup['barcode']}) already exists."
                }), 409

            cat_raw = data.get("category_id") if "category_id" in data else existing["category_id"]
            category_id = int(cat_raw) if cat_raw not in (None, "", "null") else None
            unit = str(data.get("unit") if "unit" in data else existing["unit"]).strip() or "pcs"
            buy_price = float(data.get("buy_price") if "buy_price" in data else existing["buy_price"])
            sell_price = float(data.get("sell_price") if "sell_price" in data else existing["sell_price"])
            expiry_date = str(data.get("expiry_date") if "expiry_date" in data else existing["expiry_date"]).strip()

            try:
                conn.execute("""
                    UPDATE products
                    SET barcode = ?, category_id = ?, name = ?, unit = ?,
                        buy_price = ?, sell_price = ?, expiry_date = ?
                    WHERE id = ?
                """, (barcode, category_id, name, unit, buy_price, sell_price, expiry_date, prod_id))
                conn.commit()
                return jsonify({"message": "Product updated", "name": name})
            except sqlite3.IntegrityError:
                return jsonify({"error": "Barcode already exists"}), 409

        conn.execute("DELETE FROM products WHERE id = ?", (prod_id,))
        conn.commit()
        return jsonify({"message": "Product deleted"})


# ==================== RESTOCK & DISCARDED STOCK ====================
@app.route("/api/products/<int:prod_id>/restock", methods=["POST"])
def api_restock_product(prod_id):
    with get_conn() as conn:
        p = conn.execute("SELECT * FROM products WHERE id = ?", (prod_id,)).fetchone()
        if not p:
            return jsonify({"error": "Product not found"}), 404

        data = request.get_json(silent=True) or {}
        qty = float(data.get("qty") or 0)
        if qty <= 0:
            return jsonify({"error": "Quantity must be greater than zero"}), 400

        old_qty = max(0.0, float(p["stock"] or 0))
        old_cost = float(p["buy_price"] or 0)
        unit_cost_raw = data.get("unit_cost")
        new_cost = float(unit_cost_raw) if unit_cost_raw not in (None, "") else old_cost

        final_qty = old_qty + qty
        new_avg_cost = ((old_qty * old_cost) + (qty * new_cost)) / final_qty if final_qty > 0 else new_cost

        sell_raw = data.get("sell_price")
        new_sell = float(sell_raw) if sell_raw not in (None, "") else float(p["sell_price"] or 0)

        exp_raw = data.get("expiry_date")
        new_exp = str(exp_raw).strip() if exp_raw not in (None, "") else str(p["expiry_date"] or "")
        note = normalize_spaces(data.get("note") or "")

        conn.execute("""
            UPDATE products
            SET stock = ?, buy_price = ?, sell_price = ?, expiry_date = ?
            WHERE id = ?
        """, (round(final_qty, 4), round(new_avg_cost, 4), new_sell, new_exp, prod_id))

        if data.get("record_expense", True):
            expense_amt = round(qty * new_cost, 2)
            if expense_amt > 0:
                title = f"Stock: {p['name']} (+{qty})"
                ts = now_str()
                conn.execute("""
                    INSERT INTO expenses (title, amount, method, note, entry_date, created_at)
                    VALUES (?, ?, 'cash', ?, ?, ?)
                """, (title, expense_amt, note, today_str(), ts))

        conn.commit()
        return jsonify({"message": "Stock added", "stock": round(final_qty, 4)})


@app.route("/api/products/<int:prod_id>/discard", methods=["POST"])
def api_discard_product(prod_id):
    with get_conn() as conn:
        p = conn.execute("SELECT * FROM products WHERE id = ?", (prod_id,)).fetchone()
        if not p:
            return jsonify({"error": "Product not found"}), 404

        data = request.get_json(silent=True) or {}
        qty = float(data.get("qty") or 0)
        reason = dictionary_correct_text(data.get("reason") or "Expired", uppercase=False) or "Expired"
        if qty <= 0:
            return jsonify({"error": "Invalid quantity"}), 400
        if qty > float(p["stock"] or 0):
            return jsonify({"error": "Discard quantity exceeds current stock"}), 400

        new_stock = round(float(p["stock"] or 0) - qty, 4)
        ts = now_str()
        conn.execute("UPDATE products SET stock = ? WHERE id = ?", (new_stock, prod_id))
        conn.execute("""
            INSERT INTO discarded_stock (product_id, product_name, qty, reason, entry_date, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (prod_id, p["name"], qty, reason, today_str(), ts))
        conn.commit()
        return jsonify({"message": "Stock discarded", "stock": new_stock})


@app.route("/api/discarded-stock", methods=["GET"])
def api_discarded_stock():
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM discarded_stock ORDER BY id DESC").fetchall()
        return jsonify([dict(r) for r in rows])


# ==================== HELD BILLS ====================
@app.route("/api/held-bills", methods=["GET", "POST"])
def api_held_bills():
    with get_conn() as conn:
        if request.method == "GET":
            rows = conn.execute("SELECT * FROM held_bills ORDER BY id DESC").fetchall()
            return jsonify([dict(r) for r in rows])

        data = request.get_json(silent=True) or {}
        items = data.get("items") or []
        if not items:
            return jsonify({"error": "Cart is empty"}), 400

        total_qty = sum(float(x.get("qty") or 0) for x in items)
        label = f"Hold #{conn.execute('SELECT COALESCE(MAX(id), 0) + 1 FROM held_bills').fetchone()[0]} ({total_qty:g} pcs)"
        cur = conn.execute("""
            INSERT INTO held_bills (label, cart_json, discount_pct, pay_method, paid_amt, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (
            label,
            json.dumps(items),
            float(data.get("discount_pct") or 0),
            str(data.get("pay_method") or "cash"),
            float(data.get("paid_amt") or 0),
            now_str()
        ))
        conn.commit()
        return jsonify({"id": cur.lastrowid, "label": label}), 201


@app.route("/api/held-bills/<int:bill_id>", methods=["DELETE"])
def api_held_bill_delete(bill_id):
    with get_conn() as conn:
        conn.execute("DELETE FROM held_bills WHERE id = ?", (bill_id,))
        conn.commit()
        return jsonify({"message": "Held bill removed"})


# ==================== SALES & RETURNS ====================
@app.route("/api/sales", methods=["POST"])
def api_create_sale():
    data = request.get_json(silent=True) or {}
    items = data.get("items") or []
    if not items:
        return jsonify({"error": "Cart is empty"}), 400

    disc_pct = max(0.0, min(100.0, float(data.get("discount_pct") or 0)))
    payment_method = str(data.get("payment_method") or "cash").strip().lower()
    paid = float(data.get("paid") or 0)

    with get_conn() as conn:
        subtotal = 0.0
        resolved_items = []

        for it in items:
            prod_id = it.get("product_id")
            qty = float(it.get("qty") or 0)
            if qty <= 0:
                return jsonify({"error": "Invalid item quantity"}), 400

            prod = conn.execute("SELECT * FROM products WHERE id = ?", (prod_id,)).fetchone()
            if not prod:
                return jsonify({"error": f"Product ID {prod_id} not found"}), 404

            if float(prod["stock"] or 0) < qty:
                return jsonify({"error": f"Insufficient stock for {prod['name']}"}), 400

            unit_price = float(it.get("sell_price") if it.get("sell_price") is not None else prod["sell_price"] or 0)
            line_total = round(qty * unit_price, 2)
            subtotal = round(subtotal + line_total, 2)

            resolved_items.append({
                "product_id": prod["id"],
                "product_name": prod["name"],
                "qty": qty,
                "unit_price": unit_price,
                "line_total": line_total
            })

        discount_amt = round(subtotal * (disc_pct / 100.0), 2)
        total = round(max(0.0, subtotal - discount_amt), 2)

        if paid <= 0 or paid + 1e-6 < total:
            return jsonify({"error": "Amount paid must be greater than zero and at least equal to Grand Total"}), 400

        change_amt = round(max(0.0, paid - total), 2)
        buyer_name = dictionary_correct_text(data.get("buyer_name") or "Walk-in Customer", uppercase=False) or "Walk-in Customer"
        ts = now_str()
        d_str = today_str()

        cur = conn.execute("""
            INSERT INTO sales (buyer_name, subtotal, discount_pct, discount_amt, total, paid, change_amt, payment_method, sale_date, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (buyer_name, subtotal, disc_pct, discount_amt, total, paid, change_amt, payment_method, d_str, ts))
        sale_id = cur.lastrowid

        for r_it in resolved_items:
            conn.execute("""
                INSERT INTO sale_items (sale_id, product_id, product_name, qty, returned_qty, unit_price, line_total)
                VALUES (?, ?, ?, ?, 0, ?, ?)
            """, (sale_id, r_it["product_id"], r_it["product_name"], r_it["qty"], r_it["unit_price"], r_it["line_total"]))

            conn.execute(
                "UPDATE products SET stock = ROUND(stock - ?, 4) WHERE id = ?",
                (r_it["qty"], r_it["product_id"])
            )

        conn.commit()

        sale_row = dict(conn.execute("SELECT * FROM sales WHERE id = ?", (sale_id,)).fetchone())
        saved_items = [dict(r) for r in conn.execute("SELECT * FROM sale_items WHERE sale_id = ?", (sale_id,)).fetchall()]
        return jsonify({"id": sale_id, "sale": sale_row, "items": saved_items}), 201


@app.route("/api/sales/<int:sale_id>", methods=["GET"])
def api_sale_detail(sale_id):
    with get_conn() as conn:
        sale = conn.execute("SELECT * FROM sales WHERE id = ?", (sale_id,)).fetchone()
        if not sale:
            return jsonify({"error": "Sale not found"}), 404
        items = conn.execute("SELECT * FROM sale_items WHERE sale_id = ?", (sale_id,)).fetchall()
        return jsonify({"sale": dict(sale), "items": [dict(i) for i in items]})


@app.route("/api/returns", methods=["POST"])
def api_create_return():
    data = request.get_json(silent=True) or {}
    raw_inv = str(data.get("invoice_id") or "").strip().lstrip("#")
    prod_id = data.get("product_id")
    qty = float(data.get("qty") or 0)

    if not raw_inv or not prod_id or qty <= 0:
        return jsonify({"error": "Invoice ID, product, and valid return quantity are required"}), 400

    with get_conn() as conn:
        sale = conn.execute("SELECT * FROM sales WHERE CAST(id AS TEXT) = ?", (raw_inv,)).fetchone()
        if not sale:
            return jsonify({"error": f"Invoice #{raw_inv} not found"}), 404

        s_item = conn.execute(
            "SELECT * FROM sale_items WHERE sale_id = ? AND product_id = ?",
            (sale["id"], int(prod_id))
        ).fetchone()
        if not s_item:
            return jsonify({"error": "Product does not belong to this invoice"}), 400

        remaining = round(float(s_item["qty"] or 0) - float(s_item["returned_qty"] or 0), 4)
        if qty > remaining + 1e-6:
            return jsonify({"error": f"Only {remaining} remaining to return"}), 400

        disc_pct = float(sale["discount_pct"] or 0)
        gross = round(qty * float(s_item["unit_price"] or 0), 2)
        refund = round(gross * (1.0 - disc_pct / 100.0), 2)
        ts = now_str()
        d_str = today_str()

        conn.execute(
            "UPDATE sale_items SET returned_qty = ROUND(returned_qty + ?, 4) WHERE id = ?",
            (qty, s_item["id"])
        )
        conn.execute(
            "UPDATE products SET stock = ROUND(stock + ?, 4) WHERE id = ?",
            (qty, int(prod_id))
        )
        cur = conn.execute("""
            INSERT INTO returns_log (invoice_id, product_id, product_name, qty, discount_pct, refund, return_date, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (str(sale["id"]), int(prod_id), s_item["product_name"], qty, disc_pct, refund, d_str, ts))
        conn.commit()
        return jsonify({"id": cur.lastrowid, "refund": refund, "discount_pct": disc_pct}), 201


# ==================== EXPENSES & OTHER INCOME ====================
@app.route("/api/expenses", methods=["GET", "POST"])
def api_expenses():
    with get_conn() as conn:
        if request.method == "GET":
            rows = conn.execute("SELECT * FROM expenses ORDER BY id DESC").fetchall()
            return jsonify([dict(r) for r in rows])

        data = request.get_json(silent=True) or {}
        title = dictionary_correct_text(data.get("title") or "", uppercase=False)
        amount = float(data.get("amount") or 0)
        method = str(data.get("method") or "cash").strip().lower()
        note = normalize_spaces(data.get("note") or "")
        if not title or amount <= 0:
            return jsonify({"error": "Title and positive amount are required"}), 400

        ts = now_str()
        cur = conn.execute("""
            INSERT INTO expenses (title, amount, method, note, entry_date, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (title, amount, method, note, today_str(), ts))
        conn.commit()
        return jsonify({"id": cur.lastrowid}), 201


@app.route("/api/other-income", methods=["GET", "POST"])
def api_other_income():
    with get_conn() as conn:
        if request.method == "GET":
            rows = conn.execute("SELECT * FROM other_income ORDER BY id DESC").fetchall()
            return jsonify([dict(r) for r in rows])

        data = request.get_json(silent=True) or {}
        title = dictionary_correct_text(data.get("title") or "", uppercase=False)
        amount = float(data.get("amount") or 0)
        method = str(data.get("method") or "cash").strip().lower()
        note = normalize_spaces(data.get("note") or "")
        if not title or amount <= 0:
            return jsonify({"error": "Title and positive amount are required"}), 400

        ts = now_str()
        cur = conn.execute("""
            INSERT INTO other_income (title, amount, method, note, entry_date, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (title, amount, method, note, today_str(), ts))
        conn.commit()
        return jsonify({"id": cur.lastrowid}), 201


# ==================== REPORTS ====================
@app.route("/api/reports", methods=["GET"])
def api_reports():
    from_date = str(request.args.get("from_date") or "").strip()
    to_date = str(request.args.get("to_date") or "").strip()
    method = str(request.args.get("method") or "all").strip().lower()

    with get_conn() as conn:
        sales_q = "SELECT * FROM sales WHERE 1=1"
        sales_params = []
        if from_date:
            sales_q += " AND sale_date >= ?"
            sales_params.append(from_date)
        if to_date:
            sales_q += " AND sale_date <= ?"
            sales_params.append(to_date)
        if method and method != "all":
            sales_q += " AND LOWER(payment_method) = ?"
            sales_params.append(method)
        sales_q += " ORDER BY id DESC"
        sales_rows = [dict(r) for r in conn.execute(sales_q, sales_params).fetchall()]
        period_sales = round(sum(float(s.get("total") or 0) for s in sales_rows), 2)

        exp_q = "SELECT * FROM expenses WHERE 1=1"
        exp_params = []
        if from_date:
            exp_q += " AND entry_date >= ?"
            exp_params.append(from_date)
        if to_date:
            exp_q += " AND entry_date <= ?"
            exp_params.append(to_date)
        if method and method != "all":
            exp_q += " AND LOWER(method) = ?"
            exp_params.append(method)
        exp_rows = [dict(r) for r in conn.execute(exp_q, exp_params).fetchall()]
        period_expenses = round(sum(float(e.get("amount") or 0) for e in exp_rows), 2)

        stock_val_row = conn.execute(
            "SELECT COALESCE(SUM(MAX(0, stock) * buy_price), 0) AS val FROM products"
        ).fetchone()
        stock_value = round(float(stock_val_row["val"] or 0), 2)

        return jsonify({
            "period_sales": period_sales,
            "period_expenses": period_expenses,
            "stock_value": stock_value,
            "sales": sales_rows
        })


# ==================== RUN SERVER ====================
if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
