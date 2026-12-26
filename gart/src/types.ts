export interface RouteFeatureProps {
  day_id: string;
  day_number: number;
  date: string;
  date_short?: string;
  title: string;
  location: string;
  source: "reconstructed" | "recorded" | "transit" | "rest";
  stats: {
    distance_mi: number;
    distance_km: number;
    elevation_gain_ft: number;
    cumulative_mi_start: number;
    cumulative_mi_end: number;
  };
  svg_bbox: [number, number, number, number];
  svg_pin: [number, number];
  elevation_profile: [number, number][];
}

export interface RouteGeoJSON {
  type: "FeatureCollection";
  metadata: {
    total_distance_mi: number;
    total_elevation_gain_ft: number;
    day_count: number;
    svg_viewbox: [number, number, number, number];
  };
  features: Array<{
    type: "Feature";
    properties: RouteFeatureProps;
  }>;
}

export interface DayMeta {
  id: string;
  dayNumber: number;
  dateShort: string;
  dateDisplay: string;
  location: string;
  state: string;
  states: string[];
  source: "reconstructed" | "recorded" | "transit" | "mixed" | "rest";
  distanceMi: number;
  elevationFt: number;
}
