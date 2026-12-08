// Built-in Category Presets, Accent Swatches, and Sample Recipes

export const CATEGORY_PRESETS = [
    "Cooking",
    "Baking",
    "Soap",
    "Lotion/Cosmetics"
];

export const ACCENT_SWATCHES = [
    { name: "Classic Green", hex: "#2e8b3c" },
    { name: "Slate Blue", hex: "#2b6cb0" },
    { name: "Warm Amber", hex: "#b7791f" },
    { name: "Berry Plum", hex: "#7b341e" },
    { name: "Deep Teal", hex: "#0f766e" },
    { name: "Charcoal", hex: "#334155" }
];

export function generateUid(prefix = "id") {
    const rand = Math.random().toString(36).slice(2, 8);
    const ts = Date.now().toString(36);
    return `${prefix}_${ts}_${rand}`;
}

export function createBlankRecipe() {
    return {
        id: generateUid("rec"),
        title: "Untitled Recipe",
        category: "Cooking",
        accentColor: "#2e8b3c",
        yieldText: "",
        headerNotes: "",
        footerNotes: "",
        prepSteps: [],
        ingredients: [],
        actions: [],
        createdAt: null,
        updatedAt: null
    };
}

export const SAMPLE_RECIPES = [
    {
        id: "sample_espresso_brownies",
        title: "Classic Espresso Brownies",
        category: "Baking",
        accentColor: "#2e8b3c",
        yieldText: "16 brownies (8x8 pan)",
        headerNotes: "Fudgy shiny-crust brownies inspired by Cooking for Engineers.",
        footerNotes: "Cool completely on a wire rack before slicing into {16} squares. Store airtight up to 4 days.",
        prepSteps: [
            {
                id: "p1",
                text: "Preheat oven to 350°F (175°C). Line an 8x8-inch metal baking pan with parchment sling."
            }
        ],
        ingredients: [
            { id: "i1", text: "1/2 cup (115 g) unsalted butter" },
            { id: "i2", text: "4 oz (115 g) unsweetened chocolate, chopped" },
            { id: "i3", text: "1 1/4 cups (250 g) granulated sugar" },
            { id: "i4", text: "1 tsp (4 g) espresso powder" },
            { id: "i5", text: "2 large eggs (100 g)" },
            { id: "i6", text: "1 tsp (5 g) vanilla extract" },
            { id: "i7", text: "2/3 cup (85 g) all-purpose flour" },
            { id: "i8", text: "1/3 cup (40 g) Dutch-process cocoa powder" },
            { id: "i9", text: "1/2 tsp (3 g) kosher salt" }
        ],
        actions: [
            {
                id: "a1",
                text: "melt gently\nover double boiler\nuntil smooth",
                inputs: [
                    { type: "ingredient", id: "i1" },
                    { type: "ingredient", id: "i2" }
                ]
            },
            {
                id: "a2",
                text: "whisk in warm;\ncool 5 min",
                inputs: [
                    { type: "action", id: "a1" },
                    { type: "ingredient", id: "i3" },
                    { type: "ingredient", id: "i4" }
                ]
            },
            {
                id: "a3",
                text: "beat vigorously\n1 to 2 min\nuntil glossy",
                inputs: [
                    { type: "action", id: "a2" },
                    { type: "ingredient", id: "i5" },
                    { type: "ingredient", id: "i6" }
                ]
            },
            {
                id: "a4",
                text: "sift together",
                inputs: [
                    { type: "ingredient", id: "i7" },
                    { type: "ingredient", id: "i8" },
                    { type: "ingredient", id: "i9" }
                ]
            },
            {
                id: "a5",
                text: "fold gently\njust until combined",
                inputs: [
                    { type: "action", id: "a3" },
                    { type: "action", id: "a4" }
                ]
            },
            {
                id: "a6",
                text: "bake in 8x8 pan\n350°F (175°C)\n28 to 32 min",
                inputs: [
                    { type: "action", id: "a5" }
                ]
            }
        ],
        createdAt: null,
        updatedAt: null
    },
    {
        id: "sample_goat_milk_soap",
        title: "Cold Process Goat Milk Soap",
        category: "Soap",
        accentColor: "#2b6cb0",
        yieldText: "8 bars (1000 g batch)",
        headerNotes: "5% superfat cold-process formulation. Wear eye protection and gloves when handling NaOH.",
        footerNotes: "Unmold after 24 to 48 hours, cut into 8 bars, and cure on a ventilated rack for 4 to 6 weeks.",
        prepSteps: [
            {
                id: "sp1",
                text: "Freeze goat milk into cubes ahead of time so lye temperatures stay below 90°F (32°C) and milk sugars do not scorch."
            },
            {
                id: "sp2",
                text: "Line silicone loaf mold and sanitize stick blender, digital gram scale, and heatproof pitchers."
            }
        ],
        ingredients: [
            { id: "s1", text: "180 g frozen goat milk cubes (18% batch)" },
            { id: "s2", text: "79 g distilled water" },
            { id: "s3", text: "100 g sodium hydroxide (NaOH) microbeads" },
            { id: "s4", text: "190 g coconut oil, 76°F (30% oils)" },
            { id: "s5", text: "130 g unrefined shea butter (20% oils)" },
            { id: "s6", text: "230 g olive oil (36% oils)" },
            { id: "s7", text: "60 g castor oil (9% oils)" },
            { id: "s8", text: "2 g Vitamin E T-50 antioxidant" },
            { id: "s9", text: "29 g lavender essential oil {EO-40/42}" }
        ],
        actions: [
            {
                id: "sa1",
                text: "sprinkle NaOH slowly\ninto ice-bath liquids;\nstir clear (<90°F)",
                inputs: [
                    { type: "ingredient", id: "s1" },
                    { type: "ingredient", id: "s2" },
                    { type: "ingredient", id: "s3" }
                ]
            },
            {
                id: "sa2",
                text: "melt gently\n110°F to 120°F\n(43°C to 49°C)",
                inputs: [
                    { type: "ingredient", id: "s4" },
                    { type: "ingredient", id: "s5" }
                ]
            },
            {
                id: "sa3",
                text: "whisk in liquid oils\n& T-50 to cool\nto 95°F (35°C)",
                inputs: [
                    { type: "action", id: "sa2" },
                    { type: "ingredient", id: "s6" },
                    { type: "ingredient", id: "s7" },
                    { type: "ingredient", id: "s8" }
                ]
            },
            {
                id: "sa4",
                text: "stream lye into oils;\nstick-blend to\nlight emulsion",
                inputs: [
                    { type: "action", id: "sa1" },
                    { type: "action", id: "sa3" }
                ]
            },
            {
                id: "sa5",
                text: "blend in fragrance\nat medium trace;\npour & insulate 24 hr",
                inputs: [
                    { type: "action", id: "sa4" },
                    { type: "ingredient", id: "s9" }
                ]
            }
        ],
        createdAt: null,
        updatedAt: null
    }
];

export function cloneRecipeData(recipe) {
    return JSON.parse(JSON.stringify(recipe));
}
