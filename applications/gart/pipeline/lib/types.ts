export type RouteSource = "reconstructed" | "recorded" | "transit";
export type DaySource = RouteSource | "mixed" | "rest";

export interface RoutePoint {
  lon: number;
  lat: number;
  ele?: number; // meters
  time?: string; // ISO timestamp
}

export interface DayStats {
  distance_mi: number;
  distance_km: number;
  elevation_gain_ft: number;
  elevation_gain_m: number;
  elevation_min_ft: number;
  elevation_max_ft: number;
  cumulative_mi_start: number;
  cumulative_mi_end: number;
  moving_time_min?: number;
}

export interface DayRouteFeatureProperties {
  day_id: string;
  day_number: number;
  date: string;
  date_short?: string;
  title: string;
  location: string;
  source: RouteSource | "rest";
  stats: DayStats;
  /** [minX, minY, width, height] in SVG viewBox space */
  svg_bbox: [number, number, number, number];
  /** [x, y] pin anchor in SVG viewBox space (midpoint or camp) */
  svg_pin: [number, number];
  /** Downsampled [cumDistanceMi, elevationFt] pairs */
  elevation_profile: [number, number][];
}

export interface DayRouteFeature {
  type: "Feature";
  properties: DayRouteFeatureProperties;
  geometry:
    | {
        type: "Point";
        coordinates: [number, number] | [number, number, number];
      }
    | {
        type: "LineString";
        coordinates: ([number, number] | [number, number, number])[];
      }
    | {
        type: "MultiLineString";
        coordinates: ([number, number] | [number, number, number])[][];
      };
}

export interface MergedRouteGeoJSON {
  type: "FeatureCollection";
  metadata: {
    generated_at: string;
    total_distance_mi: number;
    total_distance_km: number;
    total_elevation_gain_ft: number;
    recorded_distance_mi: number;
    reconstructed_distance_mi: number;
    transit_distance_mi?: number;
    day_count: number;
    rest_day_count?: number;
    svg_viewbox: [number, number, number, number];
  };
  features: DayRouteFeature[];
}

export interface ImageAsset {
  /** Path relative to media_base_url (e.g. "photos/day-01-coast") */
  src_webp_800: string;
  src_jpg_800: string;
  src_webp_1600?: string;
  src_jpg_1600?: string;
  width: number;
  height: number;
  alt: string;
  caption?: string;
  orientation?: "landscape" | "portrait" | "square" | "wide";
}

export interface HandwritingAsset {
  src: string;
  width: number;
  height: number;
  alt: string;
  page_label?: string;
  transcript: string;
  continues_paragraph?: boolean;
}

export interface AudioAsset {
  src: string;
  duration_sec: number;
  duration_label: string;
  title: string;
  transcript: string;
}

export type DayBlock =
  | {
      type: "phone_note";
      heading?: string;
      timestamp?: string;
      text: string;
    }
  | {
      type: "prose";
      text: string;
    }
  | {
      type: "pullquote";
      text: string;
      attribution?: string;
    }
  | {
      type: "photo";
      layout?: "wide" | "inline" | "inset";
      image: ImageAsset;
    }
  | {
      type: "photo_grid";
      columns?: 2 | 3;
      images: ImageAsset[];
    }
  | {
      type: "handwriting";
      pages: HandwritingAsset[];
      transcript?: string;
    }
  | {
      type: "audio";
      audio: AudioAsset;
    }
  | {
      type: "field_note";
      label: string;
      text: string;
    };

export interface DayGalleryPhoto {
  kind: "photo";
  id: string;
  filename: string;
  time: string;
  time_display: string;
  thumb: string;
  src_webp_800: string;
  src_jpg_800: string;
  src_webp_1600?: string;
  width: number;
  height: number;
  alt: string;
  caption?: string;
  map_x?: number;
  map_y?: number;
}

export interface DayGalleryVideo {
  kind: "video";
  id: string;
  filename: string;
  time: string;
  time_display: string;
  thumb: string;
  poster: string;
  src_mp4: string;
  width: number;
  height: number;
  duration_sec: number;
  duration_label: string;
  caption?: string;
  map_x?: number;
  map_y?: number;
}

export type DayGalleryItem = DayGalleryPhoto | DayGalleryVideo;

export interface DayMediaGallery {
  photo_count: number;
  video_count: number;
  total_count: number;
  overflow_count: number;
  hero_index: number;
  previews: DayGalleryItem[];
  items: DayGalleryItem[];
}

export interface ChronicleDay {
  id: string;
  day_number: number;
  date: string;
  date_display: string;
  date_short: string;
  title: string;
  location: string;
  state: string;
  states?: string[];
  source: DaySource;
  sources?: RouteSource[];
  camp?: string;
  weather?: string;
  summary: string;
  stats: DayStats;
  media?: DayMediaGallery;
  blocks: DayBlock[];
}

export interface ChronicleDocument {
  title: string;
  subtitle: string;
  route_name: string;
  date_range: string;
  /** Relative path (e.g. "./media") or CDN/R2 origin (e.g. "https://media.thedav.is/gart") */
  media_base_url: string;
  intro: string;
  intro_handwriting?: {
    src: string;
    width: number;
    height: number;
    alt: string;
  };
  totals: {
    days: number;
    riding_days?: number;
    rest_days?: number;
    total_photos?: number;
    total_videos?: number;
    distance_mi: number;
    distance_km: number;
    elevation_gain_ft: number;
    recorded_distance_mi: number;
    reconstructed_distance_mi: number;
    transit_distance_mi?: number;
    states_crossed: string[];
    state_anchors?: Array<{ code: string; day_id: string; date_short: string }>;
  };
  days: ChronicleDay[];
}
