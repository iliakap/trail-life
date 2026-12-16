// Starting points to pick when geolocation isn't available (or not wanted). The MVP stand-in
// for picking a point on the map (DESIGN §9 step 5). Coordinates are central stations or town
// centres, close enough that the stops within 1 km are the ones people would use.
export type City = { id: string; name: string; lat: number; lon: number };

export const CITIES: readonly City[] = [
  { id: 'tel-aviv', name: 'Tel Aviv (Azrieli)', lat: 32.0745, lon: 34.7918 },
  { id: 'jerusalem', name: 'Jerusalem (Central Station)', lat: 31.789, lon: 35.2032 },
  { id: 'haifa', name: 'Haifa (Hof HaCarmel)', lat: 32.7937, lon: 34.9576 },
  { id: 'beer-sheva', name: "Be'er Sheva (Central Station)", lat: 31.243, lon: 34.7975 },
  { id: 'netanya', name: 'Netanya', lat: 32.3275, lon: 34.8573 },
  { id: 'rishon', name: 'Rishon LeZion', lat: 31.964, lon: 34.804 },
  { id: 'petah-tikva', name: 'Petah Tikva', lat: 32.088, lon: 34.886 },
  { id: 'ashdod', name: 'Ashdod', lat: 31.79, lon: 34.639 },
  { id: 'modiin', name: "Modi'in", lat: 31.9003, lon: 35.0074 },
  { id: 'herzliya', name: 'Herzliya', lat: 32.164, lon: 34.817 },
  { id: 'rehovot', name: 'Rehovot', lat: 31.909, lon: 34.806 },
  { id: 'kfar-saba', name: 'Kfar Saba', lat: 32.177, lon: 34.907 },
  { id: 'nazareth', name: 'Nazareth', lat: 32.702, lon: 35.298 },
  { id: 'afula', name: 'Afula', lat: 32.608, lon: 35.289 },
  { id: 'karmiel', name: 'Karmiel', lat: 32.917, lon: 35.296 },
  { id: 'tiberias', name: 'Tiberias', lat: 32.794, lon: 35.531 },
];
