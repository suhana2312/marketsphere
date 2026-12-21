import { MarketDatabase } from './database';
import { hashPassword, nowIso } from '../utils/crypto';

export const DEMO_PASSWORD = 'Password123!';

export const SEED_IDS = {
  users: {
    customer1: '10000000-0000-4000-8000-000000000001',
    customer2: '10000000-0000-4000-8000-000000000002',
    seller1: '10000000-0000-4000-8000-000000000003',
    seller2: '10000000-0000-4000-8000-000000000004',
    sellerPending: '10000000-0000-4000-8000-000000000005',
    warehouse: '10000000-0000-4000-8000-000000000006',
    support: '10000000-0000-4000-8000-000000000007',
    admin: '10000000-0000-4000-8000-000000000008',
  },
  sellers: {
    apex: '20000000-0000-4000-8000-000000000001',
    nordic: '20000000-0000-4000-8000-000000000002',
    pending: '20000000-0000-4000-8000-000000000003',
  },
  warehouses: {
    apexEast: '30000000-0000-4000-8000-000000000001',
    nordicWest: '30000000-0000-4000-8000-000000000002',
  },
  categories: {
    electronics: '40000000-0000-4000-8000-000000000001',
    home: '40000000-0000-4000-8000-000000000002',
    audio: '40000000-0000-4000-8000-000000000003',
    fitness: '40000000-0000-4000-8000-000000000004',
    workspace: '40000000-0000-4000-8000-000000000005',
  },
  products: {
    headphones: '50000000-0000-4000-8000-000000000001',
    keyboard: '50000000-0000-4000-8000-000000000002',
    limitedSpeaker: '50000000-0000-4000-8000-000000000003',
    lamp: '50000000-0000-4000-8000-000000000004',
    kettle: '50000000-0000-4000-8000-000000000005',
    deskMat: '50000000-0000-4000-8000-000000000006',
    smartWatch: '50000000-0000-4000-8000-000000000007',
    standingDesk: '50000000-0000-4000-8000-000000000008',
    usbDock: '50000000-0000-4000-8000-000000000009',
    studioMic: '50000000-0000-4000-8000-000000000010',
    ceramicMug: '50000000-0000-4000-8000-000000000011',
    yogaMat: '50000000-0000-4000-8000-000000000012',
  },
  variants: {
    hpBlack: '60000000-0000-4000-8000-000000000001',
    hpSilver: '60000000-0000-4000-8000-000000000002',
    kbTactile: '60000000-0000-4000-8000-000000000003',
    kbLinear: '60000000-0000-4000-8000-000000000004',
    lastItemSpeaker: '60000000-0000-4000-8000-000000000005', // EXACTLY 1 IN STOCK (Capstone Challenge!)
    lampWarm: '60000000-0000-4000-8000-000000000006',
    kettleMatte: '60000000-0000-4000-8000-000000000007',
    deskMatWool: '60000000-0000-4000-8000-000000000008',
    watchSlate: '60000000-0000-4000-8000-000000000009',
    deskOak: '60000000-0000-4000-8000-000000000010',
    usbDockTb4: '60000000-0000-4000-8000-000000000011',
    studioMicXlr: '60000000-0000-4000-8000-000000000012',
    ceramicMugSet: '60000000-0000-4000-8000-000000000013',
    yogaMatCork: '60000000-0000-4000-8000-000000000014',
  },
  promotions: {
    welcome10: '70000000-0000-4000-8000-000000000001',
    save25: '70000000-0000-4000-8000-000000000002',
  },
};

function deterministicVector(text: string, dim = 64): number[] {
  const vec = new Array<number>(dim).fill(0);
  const tokens = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i += 1) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dim;
    vec[idx] += 1;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(5)));
}

export function seedDatabase(db: MarketDatabase): void {
  const existing = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM users');
  if (existing && existing.c > 0) return;

  const ts = nowIso();
  const pwHash = hashPassword(DEMO_PASSWORD);

  db.withTransaction(() => {
    const insertUser = (
      id: string,
      email: string,
      fullName: string,
      role: string,
      tenantId: string,
    ) => {
      db.run(
        `INSERT INTO users (id, email, password_hash, full_name, role, tenant_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [id, email, pwHash, fullName, role, tenantId, ts, ts],
      );
    };

    insertUser(SEED_IDS.users.customer1, 'alice@customer.example', 'Alice Carter', 'customer', 'platform');
    insertUser(SEED_IDS.users.customer2, 'bob@customer.example', 'Bob Nguyen', 'customer', 'platform');
    insertUser(SEED_IDS.users.seller1, 'maya@apexgear.example', 'Maya Patel', 'seller', SEED_IDS.sellers.apex);
    insertUser(SEED_IDS.users.seller2, 'erik@nordichome.example', 'Erik Lindqvist', 'seller', SEED_IDS.sellers.nordic);
    insertUser(SEED_IDS.users.sellerPending, 'sara@craftstudio.example', 'Sara Gomez', 'seller', SEED_IDS.sellers.pending);
    insertUser(SEED_IDS.users.warehouse, 'ops@warehouse.example', 'Devon Brooks', 'warehouse_operator', 'platform');
    insertUser(SEED_IDS.users.support, 'help@support.example', 'Priya Sharma', 'support_agent', 'platform');
    insertUser(SEED_IDS.users.admin, 'admin@marketsphere.example', 'Jordan Blake', 'admin', 'platform');

    // Sellers
    const insertSeller = (
      id: string,
      ownerId: string,
      name: string,
      slug: string,
      email: string,
      commissionBps: number,
      status: string,
    ) => {
      db.run(
        `INSERT INTO sellers (id, owner_user_id, business_name, slug, tax_id_masked, support_email,
          commission_rate_bps, status, approved_by, approved_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'XX-XXX9042', ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          ownerId,
          name,
          slug,
          email,
          commissionBps,
          status,
          status === 'approved' ? SEED_IDS.users.admin : null,
          status === 'approved' ? ts : null,
          ts,
          ts,
        ],
      );
    };
    insertSeller(SEED_IDS.sellers.apex, SEED_IDS.users.seller1, 'Apex Gear Labs', 'apex-gear-labs', 'support@apexgear.example', 1200, 'approved');
    insertSeller(SEED_IDS.sellers.nordic, SEED_IDS.users.seller2, 'Nordic Home Studio', 'nordic-home-studio', 'hello@nordichome.example', 1000, 'approved');
    insertSeller(SEED_IDS.sellers.pending, SEED_IDS.users.sellerPending, 'Craft Studio Co', 'craft-studio-co', 'hi@craftstudio.example', 1500, 'under_review');

    // Warehouses
    db.run(
      `INSERT INTO warehouses (id, seller_id, code, name, region, is_active, created_at)
       VALUES (?, ?, 'APEX-US-E1', 'Apex East Fulfillment Hub', 'us-east', 1, ?)`,
      [SEED_IDS.warehouses.apexEast, SEED_IDS.sellers.apex, ts],
    );
    db.run(
      `INSERT INTO warehouses (id, seller_id, code, name, region, is_active, created_at)
       VALUES (?, ?, 'NORDIC-US-W1', 'Nordic West Depot', 'us-west', 1, ?)`,
      [SEED_IDS.warehouses.nordicWest, SEED_IDS.sellers.nordic, ts],
    );

    // Categories
    const categories = [
      [SEED_IDS.categories.electronics, 'electronics', 'Electronics'],
      [SEED_IDS.categories.audio, 'audio', 'Audio'],
      [SEED_IDS.categories.workspace, 'workspace', 'Workspace'],
      [SEED_IDS.categories.home, 'home-living', 'Home & Living'],
      [SEED_IDS.categories.fitness, 'fitness', 'Fitness & Wearables'],
    ] as const;
    for (const [id, slug, name] of categories) {
      db.run('INSERT INTO categories (id, slug, name, created_at) VALUES (?, ?, ?, ?)', [id, slug, name, ts]);
    }

    // Products + Variants + Inventory + Ledger
    const addProduct = (opts: {
      id: string;
      sellerId: string;
      categoryId: string;
      slug: string;
      title: string;
      description: string;
      brand: string;
      imageUrl: string;
      rating: number;
      reviews: number;
      variants: Array<{
        id: string;
        sku: string;
        title: string;
        attrs: Record<string, string>;
        priceCents: number;
        compareAt?: number;
        warehouseId: string;
        stock: number;
        safety?: number;
      }>;
    }) => {
      db.run(
        `INSERT INTO products (id, seller_id, category_id, slug, title, description, brand, status, rating_avg, review_count, image_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
        [
          opts.id,
          opts.sellerId,
          opts.categoryId,
          opts.slug,
          opts.title,
          opts.description,
          opts.brand,
          opts.rating,
          opts.reviews,
          opts.imageUrl,
          ts,
          ts,
        ],
      );
      for (const v of opts.variants) {
        db.run(
          `INSERT INTO product_variants (id, product_id, sku, title, attributes_json, price_cents, compare_at_cents, currency, weight_grams, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'USD', 450, 1, ?, ?)`,
          [v.id, opts.id, v.sku, v.title, JSON.stringify(v.attrs), v.priceCents, v.compareAt ?? null, ts, ts],
        );
        db.run(
          `INSERT INTO inventory_balances (id, variant_id, warehouse_id, on_hand_qty, reserved_qty, safety_stock, version, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
          [`inv-${v.id}`, v.id, v.warehouseId, v.stock, v.safety ?? 2, ts],
        );
        db.run(
          `INSERT INTO stock_ledger (id, variant_id, warehouse_id, movement_type, delta_on_hand, delta_reserved, reference_type, reference_id, idempotency_key, actor_id, reason, created_at)
           VALUES (?, ?, ?, 'restock', ?, 0, 'seed', 'initial-load', ?, ?, 'Initial synthetic stock', ?)`,
          [`led-${v.id}`, v.id, v.warehouseId, v.stock, `seed-restock-${v.sku}`, SEED_IDS.users.admin, ts],
        );
      }
    };

    addProduct({
      id: SEED_IDS.products.headphones,
      sellerId: SEED_IDS.sellers.apex,
      categoryId: SEED_IDS.categories.audio,
      slug: 'aero-anc-studio-headphones',
      title: 'Aero ANC Studio Headphones',
      description: 'Wireless adaptive noise-cancelling over-ear headphones with 42-hour battery life, lossless USB-C audio, and dual-device multipoint pairing.',
      brand: 'ApexAudio',
      imageUrl: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=800&q=80',
      rating: 4.8,
      reviews: 128,
      variants: [
        { id: SEED_IDS.variants.hpBlack, sku: 'APX-HP-BLK-01', title: 'Obsidian Black', attrs: { color: 'Black' }, priceCents: 24900, compareAt: 29900, warehouseId: SEED_IDS.warehouses.apexEast, stock: 24 },
        { id: SEED_IDS.variants.hpSilver, sku: 'APX-HP-SLV-02', title: 'Brushed Silver', attrs: { color: 'Silver' }, priceCents: 25900, compareAt: 29900, warehouseId: SEED_IDS.warehouses.apexEast, stock: 12 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.keyboard,
      sellerId: SEED_IDS.sellers.apex,
      categoryId: SEED_IDS.categories.workspace,
      slug: 'keycraft-75-mechanical-keyboard',
      title: 'KeyCraft 75% Mechanical Keyboard',
      description: 'Gasket-mounted anodized aluminum mechanical keyboard with hot-swappable switches, PBT keycaps, and tri-mode Bluetooth/2.4GHz/USB-C connectivity.',
      brand: 'ApexGear',
      imageUrl: 'https://images.unsplash.com/photo-1587829741301-dc798b83add3?w=800&q=80',
      rating: 4.9,
      reviews: 84,
      variants: [
        { id: SEED_IDS.variants.kbTactile, sku: 'APX-KB-TAC-75', title: 'Slate / Tactile Switches', attrs: { switch: 'Tactile', layout: '75%' }, priceCents: 16900, warehouseId: SEED_IDS.warehouses.apexEast, stock: 18 },
        { id: SEED_IDS.variants.kbLinear, sku: 'APX-KB-LIN-75', title: 'Slate / Linear Switches', attrs: { switch: 'Linear', layout: '75%' }, priceCents: 16900, warehouseId: SEED_IDS.warehouses.apexEast, stock: 9 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.limitedSpeaker,
      sellerId: SEED_IDS.sellers.apex,
      categoryId: SEED_IDS.categories.audio,
      slug: 'pulse-reference-speaker-limited',
      title: 'Pulse Reference Speaker (Last Unit Edition)',
      description: 'Limited-run studio reference Bluetooth speaker crafted with walnut veneer and tuned DSP bass. Only 1 unit remains for concurrent reservation testing.',
      brand: 'ApexAudio',
      imageUrl: 'https://images.unsplash.com/photo-1545454675-3531b543be5d?w=800&q=80',
      rating: 4.9,
      reviews: 19,
      variants: [
        { id: SEED_IDS.variants.lastItemSpeaker, sku: 'APX-SPK-LAST-01', title: 'Walnut Limited', attrs: { edition: 'Limited' }, priceCents: 19900, warehouseId: SEED_IDS.warehouses.apexEast, stock: 1, safety: 0 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.smartWatch,
      sellerId: SEED_IDS.sellers.apex,
      categoryId: SEED_IDS.categories.fitness,
      slug: 'stratos-gps-fitness-watch',
      title: 'Stratos GPS Fitness Watch',
      description: 'Dual-band GPS smartwatch with sapphire crystal lens, 14-day battery life, HRV sleep tracking, and 5ATM swim resistance.',
      brand: 'ApexFit',
      imageUrl: 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=800&q=80',
      rating: 4.6,
      reviews: 62,
      variants: [
        { id: SEED_IDS.variants.watchSlate, sku: 'APX-WT-SLT-44', title: '44mm Titanium Slate', attrs: { size: '44mm', color: 'Slate' }, priceCents: 31900, compareAt: 36900, warehouseId: SEED_IDS.warehouses.apexEast, stock: 15 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.lamp,
      sellerId: SEED_IDS.sellers.nordic,
      categoryId: SEED_IDS.categories.home,
      slug: 'solis-architectural-desk-lamp',
      title: 'Solis Architectural Desk Lamp',
      description: 'Stepless CRI-97 LED desk lamp with weighted brass base, warm-to-daylight color tuning, and flicker-free diffuser for long focus sessions.',
      brand: 'NordicHome',
      imageUrl: 'https://images.unsplash.com/photo-1507473885765-e6ed057f782c?w=800&q=80',
      rating: 4.7,
      reviews: 47,
      variants: [
        { id: SEED_IDS.variants.lampWarm, sku: 'NRD-LMP-BRS-01', title: 'Brushed Brass', attrs: { finish: 'Brass' }, priceCents: 12900, warehouseId: SEED_IDS.warehouses.nordicWest, stock: 32 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.kettle,
      sellerId: SEED_IDS.sellers.nordic,
      categoryId: SEED_IDS.categories.home,
      slug: 'fjord-gooseneck-electric-kettle',
      title: 'Fjord Gooseneck Electric Kettle',
      description: 'Precision pour-over electric kettle with PID temperature control (104°F–212°F), 60-minute hold timer, and stainless steel gooseneck spout.',
      brand: 'NordicHome',
      imageUrl: 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=800&q=80',
      rating: 4.8,
      reviews: 91,
      variants: [
        { id: SEED_IDS.variants.kettleMatte, sku: 'NRD-KTL-MAT-09', title: 'Matte Charcoal 0.9L', attrs: { capacity: '0.9L', finish: 'Charcoal' }, priceCents: 11500, warehouseId: SEED_IDS.warehouses.nordicWest, stock: 22 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.deskMat,
      sellerId: SEED_IDS.sellers.nordic,
      categoryId: SEED_IDS.categories.workspace,
      slug: 'merino-felt-desk-mat-large',
      title: 'Merino Felt Desk Mat (Large)',
      description: 'OEKO-TEX certified 3mm wool felt desk pad with natural cork underside to protect hardwood surfaces and dampen keyboard acoustics.',
      brand: 'NordicHome',
      imageUrl: 'https://images.unsplash.com/photo-1593642632559-0c6d3fc62b89?w=800&q=80',
      rating: 4.5,
      reviews: 53,
      variants: [
        { id: SEED_IDS.variants.deskMatWool, sku: 'NRD-MAT-GRY-L', title: 'Heather Grey 90x40cm', attrs: { size: 'Large', color: 'Grey' }, priceCents: 5900, warehouseId: SEED_IDS.warehouses.nordicWest, stock: 45 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.standingDesk,
      sellerId: SEED_IDS.sellers.nordic,
      categoryId: SEED_IDS.categories.workspace,
      slug: 'atelier-solid-oak-standing-desk',
      title: 'Atelier Solid Oak Standing Desk',
      description: 'Dual-motor height-adjustable desk crafted from FSC-certified European oak with anti-collision sensors, cable tray, and 4 memory presets.',
      brand: 'NordicHome',
      imageUrl: 'https://images.unsplash.com/photo-1518455027359-f3f8164ba6bd?w=800&q=80',
      rating: 4.9,
      reviews: 34,
      variants: [
        { id: SEED_IDS.variants.deskOak, sku: 'NRD-DSK-OAK-60', title: 'Natural Oak 60x30"', attrs: { width: '60in', wood: 'Oak' }, priceCents: 74900, compareAt: 84900, warehouseId: SEED_IDS.warehouses.nordicWest, stock: 5 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.usbDock,
      sellerId: SEED_IDS.sellers.apex,
      categoryId: SEED_IDS.categories.electronics,
      slug: 'nova-thunderbolt-4-pro-dock',
      title: 'Nova Thunderbolt 4 Pro Dock',
      description: '14-port Thunderbolt 4 hub with 96W laptop charging, dual 4K60Hz display output, 2.5GbE Ethernet, and UHS-II SD reader.',
      brand: 'ApexGear',
      imageUrl: 'https://images.unsplash.com/photo-1591799264318-7e6ef8ddb7ea?w=800&q=80',
      rating: 4.7,
      reviews: 41,
      variants: [
        { id: SEED_IDS.variants.usbDockTb4, sku: 'APX-DCK-TB4-01', title: 'Space Grey Aluminum', attrs: { ports: '14' }, priceCents: 21900, compareAt: 25900, warehouseId: SEED_IDS.warehouses.apexEast, stock: 19 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.studioMic,
      sellerId: SEED_IDS.sellers.apex,
      categoryId: SEED_IDS.categories.audio,
      slug: 'vocalis-dynamic-usb-xlr-mic',
      title: 'Vocalis Dynamic USB/XLR Microphone',
      description: 'Broadcast-grade cardioid dynamic microphone with dual USB-C/XLR output, built-in shock mount, and zero-latency headphone monitoring.',
      brand: 'ApexAudio',
      imageUrl: 'https://images.unsplash.com/photo-1590602847861-f357a9332bbc?w=800&q=80',
      rating: 4.8,
      reviews: 73,
      variants: [
        { id: SEED_IDS.variants.studioMicXlr, sku: 'APX-MIC-DYN-01', title: 'Matte Black', attrs: { interface: 'USB-C/XLR' }, priceCents: 14900, warehouseId: SEED_IDS.warehouses.apexEast, stock: 26 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.ceramicMug,
      sellerId: SEED_IDS.sellers.nordic,
      categoryId: SEED_IDS.categories.home,
      slug: 'stoneware-espresso-mug-set',
      title: 'Stoneware Espresso Mug Set (4-Pack)',
      description: 'Hand-glazed matte ceramic espresso cups fired at 1280°C for superior heat retention. Dishwasher and microwave safe.',
      brand: 'NordicHome',
      imageUrl: 'https://images.unsplash.com/photo-1514228742587-6b1558fcca3d?w=800&q=80',
      rating: 4.6,
      reviews: 58,
      variants: [
        { id: SEED_IDS.variants.ceramicMugSet, sku: 'NRD-MUG-STN-04', title: 'Oat & Slate Set', attrs: { count: '4' }, priceCents: 4800, warehouseId: SEED_IDS.warehouses.nordicWest, stock: 38 },
      ],
    });

    addProduct({
      id: SEED_IDS.products.yogaMat,
      sellerId: SEED_IDS.sellers.nordic,
      categoryId: SEED_IDS.categories.fitness,
      slug: 'terra-natural-cork-training-mat',
      title: 'Terra Natural Cork Training Mat',
      description: 'Antimicrobial high-density cork yoga and mobility mat with natural rubber grip base and etched alignment guides.',
      brand: 'NordicHome',
      imageUrl: 'https://images.unsplash.com/photo-1601925260368-ae2f83cf8b7f?w=800&q=80',
      rating: 4.7,
      reviews: 39,
      variants: [
        { id: SEED_IDS.variants.yogaMatCork, sku: 'NRD-YGM-CRK-06', title: '6mm Natural Cork', attrs: { thickness: '6mm' }, priceCents: 8900, warehouseId: SEED_IDS.warehouses.nordicWest, stock: 21 },
      ],
    });

    // Promotions
    const startsAt = new Date(Date.now() - 86400 * 1000).toISOString();
    const endsAt = new Date(Date.now() + 365 * 86400 * 1000).toISOString();
    db.run(
      `INSERT INTO promotions (id, code, title, discount_type, discount_value, min_subtotal_cents, max_discount_cents, usage_limit, per_user_limit, used_count, starts_at, ends_at, is_active)
       VALUES (?, 'WELCOME10', '10% off orders over $50', 'percentage', 10, 5000, 10000, 500, 2, 0, ?, ?, 1)`,
      [SEED_IDS.promotions.welcome10, startsAt, endsAt],
    );
    db.run(
      `INSERT INTO promotions (id, code, title, discount_type, discount_value, min_subtotal_cents, max_discount_cents, usage_limit, per_user_limit, used_count, starts_at, ends_at, is_active)
       VALUES (?, 'SAVE25', '$25 off orders over $150', 'fixed', 2500, 15000, 2500, 200, 1, 0, ?, ?, 1)`,
      [SEED_IDS.promotions.save25, startsAt, endsAt],
    );

    // Sample verified review
    db.run(
      `INSERT INTO reviews (id, product_id, user_id, rating, title, comment, is_verified, created_at)
       VALUES ('80000000-0000-4000-8000-000000000001', ?, ?, 5, 'Superb sound isolation', 'Used daily on flights and open offices. Comfort and battery life exceed expectations.', 1, ?)`,
      [SEED_IDS.products.headphones, SEED_IDS.users.customer1, ts],
    );

    // AI Documents & Chunks (Demonstrates tenant + role + access scope isolation for Assessment 03 AI & 04 AI)
    const docs = [
      {
        id: '90000000-0000-4000-8000-000000000001',
        tenantId: 'platform',
        sellerId: null,
        sourceType: 'policy',
        sourceId: 'returns-policy-v2',
        title: 'MarketSphere Return & Refund Policy',
        scope: 'public',
        roles: ['customer', 'seller', 'warehouse_operator', 'support_agent', 'admin'],
        text: 'Customers may return eligible unused items within 30 days of delivery. Refunds over $50 require human support agent approval before provider refund execution. Duplicate refund requests are blocked using idempotency keys.',
      },
      {
        id: '90000000-0000-4000-8000-000000000002',
        tenantId: 'platform',
        sellerId: null,
        sourceType: 'faq',
        sourceId: 'shipping-sla-v1',
        title: 'Shipping SLA & Carrier Guide',
        scope: 'public',
        roles: ['customer', 'seller', 'warehouse_operator', 'support_agent', 'admin'],
        text: 'Standard shipping takes 3-5 business days via MarketExpress. Orders ship from seller-assigned warehouses. Partial fulfillment is supported when items belong to multiple sellers or warehouses.',
      },
      {
        id: '90000000-0000-4000-8000-000000000003',
        tenantId: SEED_IDS.sellers.apex,
        sellerId: SEED_IDS.sellers.apex,
        sourceType: 'seller_sop',
        sourceId: 'apex-pricing-sop',
        title: 'Apex Gear Labs Private Margin SOP',
        scope: 'seller_tenant',
        roles: ['seller', 'admin'],
        text: 'CONFIDENTIAL TENANT RECORD (Apex Gear Labs): Minimum wholesale margin floor is 32%. Do not approve promo stacking exceeding 15% on Aero ANC Studio Headphones.',
      },
      {
        id: '90000000-0000-4000-8000-000000000004',
        tenantId: 'platform',
        sellerId: null,
        sourceType: 'policy',
        sourceId: 'admin-risk-playbook',
        title: 'Admin Fraud & Incident Playbook',
        scope: 'admin',
        roles: ['admin'],
        text: 'ADMIN ONLY: When duplicate payment webhooks arrive, verify HMAC signature first and deduplicate on (provider, provider_event_id). Disable AI write tools immediately via AI_ENABLED=false during runaway tool incidents.',
      },
    ];

    for (const d of docs) {
      db.run(
        `INSERT INTO ai_documents (id, tenant_id, seller_id, source_type, source_id, title, access_scope, allowed_roles_json, content_hash, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [d.id, d.tenantId, d.sellerId, d.sourceType, d.sourceId, d.title, d.scope, JSON.stringify(d.roles), `hash-${d.sourceId}`, ts, ts],
      );
      db.run(
        `INSERT INTO ai_document_chunks (id, document_id, tenant_id, access_scope, allowed_roles_json, chunk_index, content, source_ref, embedding_version, embedding_json, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'deterministic_hash_v1', ?, ?)`,
        [
          `chunk-${d.id}`,
          d.id,
          d.tenantId,
          d.scope,
          JSON.stringify(d.roles),
          d.text,
          `${d.sourceType}:${d.sourceId}#0`,
          JSON.stringify(deterministicVector(`${d.title} ${d.text}`)),
          ts,
        ],
      );
    }
  });
}
