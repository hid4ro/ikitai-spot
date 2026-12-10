/* The map stays a white map in every page theme (the basemap does not
   change with the theme), so what is drawn on it keeps the light theme's
   ink too. Reading the page tokens here would hand the map the dark
   theme's pale greens, which wash out on the white map. These match the
   light values in theme.css and diary.css. */
export const MAP_INK = {
  accent: "#14532d",
  signal: "#ea580c",
  stay: "#fdfefb",
  mode: {
    train: "#14532d",
    walk: "#7d8f83",
    road: "#475569",
    bike: "#ea580c",
    unknown: "#b8c2b9",
  },
} as const;
