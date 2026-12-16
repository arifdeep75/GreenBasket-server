import { connectToDatabase, disconnectFromDatabase } from "./db.js";
import { Product } from "../models/product.js";
import { Store } from "../models/store.js";

/**
 * Seeds a realistic grocery catalogue so the storefront, shop filters and
 * featured/offer sections have live data from day one.
 * Usage: npm run seed:products
 */

type SeedProduct = {
  name: string;
  slug: string;
  description: string;
  category: string;
  unit: string;
  storeName: string;
  storeAddress: string;
  image: string;
  regularPrice: number;
  discountPercent: number;
  stock: number;
  isFeatured: boolean;
};

const products: SeedProduct[] = [
  {
    name: "Hybrid Tomatoes",
    slug: "hybrid-tomatoes",
    description:
      "Firm, juicy red tomatoes picked at peak ripeness from nearby farms. Perfect for curries, salads and fresh chutneys.",
    category: "Fresh Vegetables",
    unit: "1 kg",
    storeName: "Shantinagar Fresh Mart",
    storeAddress: "Shop 12, Shantinagar Market, Dhaka",
    image: "/images/products/tomatoes.jpg",
    regularPrice: 70,
    discountPercent: 10,
    stock: 48,
    isFeatured: true,
  },
  {
    name: "Organic Carrots",
    slug: "organic-carrots",
    description:
      "Sweet, crunchy carrots grown without synthetic pesticides. Great for soups, stir-fries and healthy snacking.",
    category: "Fresh Vegetables",
    unit: "500 g",
    storeName: "Green Valley Organics",
    storeAddress: "House 8, Road 5, Dhanmondi, Dhaka",
    image: "/images/products/carrots.jpg",
    regularPrice: 95,
    discountPercent: 0,
    stock: 26,
    isFeatured: true,
  },
  {
    name: "Fresh Mixed Vegetables",
    slug: "fresh-mixed-vegetables",
    description:
      "A colourful bundle of cabbage, broccoli, zucchini and seasonal greens — everything you need for a week of fresh cooking.",
    category: "Fresh Vegetables",
    unit: "1 kg",
    storeName: "Green Valley Organics",
    storeAddress: "House 8, Road 5, Dhanmondi, Dhaka",
    image: "/images/products/mixed-veg.jpg",
    regularPrice: 140,
    discountPercent: 20,
    stock: 30,
    isFeatured: true,
  },
  {
    name: "Red Onions",
    slug: "red-onions",
    description:
      "Pungent, flavourful red onions with tight, papery skins. A kitchen staple for every Bangladeshi dish.",
    category: "Fresh Vegetables",
    unit: "1 kg",
    storeName: "Kazi Bazar Provisions",
    storeAddress: "42 Kazi Bazar Lane, Old Dhaka",
    image: "/images/products/onions.jpg",
    regularPrice: 80,
    discountPercent: 15,
    stock: 60,
    isFeatured: false,
  },
  {
    name: "Fresh Red Chillies",
    slug: "fresh-red-chillies",
    description:
      "Bright, fiery red chillies with a fresh crunch. Add a kick of heat to curries, bhuna and pickles.",
    category: "Fresh Vegetables",
    unit: "250 g",
    storeName: "Shantinagar Fresh Mart",
    storeAddress: "Shop 12, Shantinagar Market, Dhaka",
    image: "/images/products/chillies.jpg",
    regularPrice: 85,
    discountPercent: 0,
    stock: 18,
    isFeatured: false,
  },
  {
    name: "Ripe Bananas",
    slug: "ripe-bananas",
    description:
      "Naturally ripened, soft and sweet bananas — a quick energy boost for breakfast or afternoon tea.",
    category: "Seasonal Fruits",
    unit: "1 dozen",
    storeName: "Shantinagar Fresh Mart",
    storeAddress: "Shop 12, Shantinagar Market, Dhaka",
    image: "/images/products/bananas.jpg",
    regularPrice: 130,
    discountPercent: 10,
    stock: 35,
    isFeatured: true,
  },
  {
    name: "Seasonal Fruit Box",
    slug: "seasonal-fruit-box",
    description:
      "A hand-picked assortment of ripe seasonal fruits — mangoes, apples, guavas and more, packed fresh on the day of delivery.",
    category: "Seasonal Fruits",
    unit: "2 kg box",
    storeName: "Green Valley Organics",
    storeAddress: "House 8, Road 5, Dhanmondi, Dhaka",
    image: "/images/products/fruit-box.jpg",
    regularPrice: 950,
    discountPercent: 20,
    stock: 12,
    isFeatured: true,
  },
  {
    name: "Fresh Cow's Milk",
    slug: "fresh-cows-milk",
    description:
      "Creamy, farm-fresh cow's milk chilled and bottled the same morning. Ideal for tea, cereal and home-made sweets.",
    category: "Dairy & Eggs",
    unit: "1 litre",
    storeName: "Green Valley Dairy",
    storeAddress: "Savar Dairy Farm Road, Dhaka",
    image: "/images/products/milk.jpg",
    regularPrice: 95,
    discountPercent: 0,
    stock: 30,
    isFeatured: false,
  },
  {
    name: "Farm Fresh Eggs",
    slug: "farm-fresh-eggs",
    description:
      "Free-range, protein-rich eggs with rich golden yolks, collected daily from local poultry farms.",
    category: "Dairy & Eggs",
    unit: "12 pieces",
    storeName: "Green Valley Dairy",
    storeAddress: "Savar Dairy Farm Road, Dhaka",
    image: "/images/products/eggs.jpg",
    regularPrice: 165,
    discountPercent: 8,
    stock: 22,
    isFeatured: true,
  },
  {
    name: "Aged Cheese Block",
    slug: "aged-cheese-block",
    description:
      "A rich, nutty cheese block matured for a deeper flavour. Grate over pasta, melt into sandwiches or serve on a board.",
    category: "Dairy & Eggs",
    unit: "250 g",
    storeName: "Green Valley Dairy",
    storeAddress: "Savar Dairy Farm Road, Dhaka",
    image: "/images/products/cheese.jpg",
    regularPrice: 480,
    discountPercent: 0,
    stock: 9,
    isFeatured: false,
  },
  {
    name: "Artisan Sourdough Loaf",
    slug: "artisan-sourdough-loaf",
    description:
      "Slow-fermented sourdough with a crackling crust and soft, tangy crumb. Baked fresh every morning in small batches.",
    category: "Bakery & Breads",
    unit: "500 g loaf",
    storeName: "Rahman's Bakehouse",
    storeAddress: "27 Road 11, Banani, Dhaka",
    image: "/images/products/sourdough.jpg",
    regularPrice: 320,
    discountPercent: 15,
    stock: 10,
    isFeatured: true,
  },
  {
    name: "French Baguettes",
    slug: "french-baguettes",
    description:
      "Crisp golden baguettes with a light, airy interior. Perfect alongside soup, cheese or your morning butter and jam.",
    category: "Bakery & Breads",
    unit: "Pack of 2",
    storeName: "Rahman's Bakehouse",
    storeAddress: "27 Road 11, Banani, Dhaka",
    image: "/images/products/baguettes.jpg",
    regularPrice: 180,
    discountPercent: 0,
    stock: 14,
    isFeatured: false,
  },
  {
    name: "Premium Miniket Rice",
    slug: "premium-miniket-rice",
    description:
      "Long-grain, aromatic miniket rice polished to perfection. Cooks up fluffy and separate — ideal for polao and everyday meals.",
    category: "Rice, Grains & Pulses",
    unit: "5 kg",
    storeName: "Kazi Bazar Provisions",
    storeAddress: "42 Kazi Bazar Lane, Old Dhaka",
    image: "/images/products/rice.jpg",
    regularPrice: 620,
    discountPercent: 5,
    stock: 40,
    isFeatured: true,
  },
  {
    name: "Brown Rice",
    slug: "brown-rice",
    description:
      "Whole-grain brown rice with a gentle nutty flavour and extra fibre. A wholesome choice for everyday meals.",
    category: "Rice, Grains & Pulses",
    unit: "1 kg",
    storeName: "Kazi Bazar Provisions",
    storeAddress: "42 Kazi Bazar Lane, Old Dhaka",
    image: "/images/products/brown-rice.jpg",
    regularPrice: 190,
    discountPercent: 0,
    stock: 26,
    isFeatured: false,
  },
  {
    name: "Mixed Pulses Combo",
    slug: "mixed-pulses-combo",
    description:
      "A protein-packed mix of chickpeas, kidney beans and green gram — ready for hearty curries, salads and snacks.",
    category: "Rice, Grains & Pulses",
    unit: "1 kg",
    storeName: "Kazi Bazar Provisions",
    storeAddress: "42 Kazi Bazar Lane, Old Dhaka",
    image: "/images/products/pulses.jpg",
    regularPrice: 340,
    discountPercent: 12,
    stock: 20,
    isFeatured: false,
  },
  {
    name: "Mixed Dal & Spice Combo",
    slug: "mixed-dal-spice-combo",
    description:
      "Masoor, mug and chickpea lentils paired with everyday whole spices — a convenient pantry kit for weeknight dals.",
    category: "Snacks & Pantry",
    unit: "750 g",
    storeName: "Kazi Bazar Provisions",
    storeAddress: "42 Kazi Bazar Lane, Old Dhaka",
    image: "/images/products/dal-spice.jpg",
    regularPrice: 420,
    discountPercent: 10,
    stock: 15,
    isFeatured: false,
  },
  {
    name: "Lemon & Mint Cooler",
    slug: "lemon-mint-cooler",
    description:
      "A refreshing cold-pressed blend of lemons and fresh mint leaves. No added colours — just chill, pour and enjoy.",
    category: "Beverages & Juices",
    unit: "500 ml",
    storeName: "Rahman's Bakehouse",
    storeAddress: "27 Road 11, Banani, Dhaka",
    image: "/images/products/juice.jpg",
    regularPrice: 150,
    discountPercent: 20,
    stock: 28,
    isFeatured: true,
  },
  {
    name: "Cold-Pressed Mustard Oil",
    slug: "cold-pressed-mustard-oil",
    description:
      "Traditional wood-pressed shorsher tel with a bold aroma. The authentic choice for fish curries, bhartas and pickles.",
    category: "Oils, Sauces & Spreads",
    unit: "1 litre",
    storeName: "Kazi Bazar Provisions",
    storeAddress: "42 Kazi Bazar Lane, Old Dhaka",
    image: "/images/products/mustard-oil-bottle.jpg",
    regularPrice: 340,
    discountPercent: 10,
    stock: 24,
    isFeatured: true,
  },
];

async function seedProducts(): Promise<void> {
  await connectToDatabase();

  const storeIds = new Map<string, string>();
  const storeRecords = new Map<string, string>();
  for (const product of products) {
    storeRecords.set(product.storeName, product.storeAddress);
  }

  for (const [name, address] of storeRecords) {
    const store = await Store.findOneAndUpdate(
      { name },
      {
        $set: { address, isActive: true },
        $setOnInsert: { managerId: null },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
    if (!store) {
      throw new Error(`Store "${name}" could not be seeded.`);
    }
    storeIds.set(name, String(store._id));
  }

  let inserted = 0;
  let updated = 0;

  for (const product of products) {
    const storeId = storeIds.get(product.storeName);
    if (!storeId) {
      throw new Error(`Store "${product.storeName}" is missing from the seed data.`);
    }
    const result = await Product.updateOne(
      { slug: product.slug },
      { $set: { ...product, storeId, isActive: true } },
      { upsert: true },
    );
    if (result.upsertedCount > 0) inserted += 1;
    else updated += 1;
  }

  const total = await Product.countDocuments({ isActive: true });

  console.log(
    `[seed] Products ready: ${inserted} inserted, ${updated} updated, ${total} active in catalogue.`,
  );
}

seedProducts()
  .catch((error: unknown) => {
    console.error(
      "[seed] Failed to seed products:",
      error instanceof Error ? error.message : error,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectFromDatabase();
  });
