export const IMAGEMAGICK_RESOURCE_LIMIT_ARGS = [
  "-limit", "area", "100MP",
  "-limit", "memory", "256MiB",
  "-limit", "map", "512MiB",
  "-limit", "disk", "512MiB",
] as const;
