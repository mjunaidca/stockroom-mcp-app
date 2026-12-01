// One plain sentence per product in the demo catalog, for find_products
// (Step 08). The Step 05 data has only names, and a name alone ("DET-2KG,
// Washing Powder 2kg") gives search by meaning little to work with.
// npm run embed writes these into products.description for a company and
// embeds them. Keyed by SKU, which is unique per company.
export const PRODUCT_DESCRIPTIONS: Record<string, string> = {
  "ATTA-10": "Stone-ground whole wheat flour in a 10 kg bag, for rotis, chapatis and everyday bread.",
  "DAAL-MSR-1": "Split red lentils (masoor daal), 1 kg, quick to cook for everyday daal.",
  "DET-2KG": "Laundry detergent powder, 2 kg, for washing clothes by hand or in a machine and lifting tough stains.",
  "DISH-LIQ-1": "Dishwashing liquid, 1 litre, cuts through grease on pots, pans and plates.",
  "GHEE-BAN-1": "Banaspati vegetable ghee, 1 kg tin, a solid cooking fat for frying and traditional dishes.",
  "JUICE-MNG-1": "Mango fruit juice in 1 litre cartons, pack of 12, a sweet drink best served chilled.",
  "OIL-CAN-5": "Canola cooking oil, 5 litre bottle, light oil for frying and everyday cooking.",
  "OIL-SUN-3": "Sunflower cooking oil, 3 litre bottle, for frying and baking.",
  "RICE-BAS-5": "Long-grain basmati rice, 5 kg, aromatic rice for biryani and pulao.",
  "RICE-SEL-10": "Sella (parboiled) rice, 10 kg sack, firm grains that stay separate, popular with caterers.",
  "SAF-10": "Pure saffron threads, 10 g, a premium spice for colour and aroma in rice and desserts.",
  "SOAP-BAR-6": "Bath soap bars, pack of 6, for washing hands and bathing.",
  "SPC-BIR-50": "Biryani spice mix, 50 g packets, box of 12, a ready masala blend for biryani.",
  "SPC-HLD-200": "Ground turmeric (haldi), 200 g, a yellow spice for curries and daal.",
  "SPC-RED-200": "Red chilli powder, 200 g, adds heat to curries and marinades.",
  "TEA-BLK-950": "Loose black tea, 950 g, strong leaves for milky chai.",
  "TEA-GRN-25": "Green tea, 25 bags, a light caffeinated drink.",
  "WATER-15": "Mineral drinking water, 1.5 litre bottles, pack of 6.",
};
