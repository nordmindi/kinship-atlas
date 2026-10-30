-- Profile photos were stored in the family-media bucket and on family
-- members, but not in public.media. Admin Media Management reads that table.

INSERT INTO public.media (url, user_id, media_type, file_name, file_size, created_at)
SELECT
  'http://localhost:60011/storage/v1/object/public/family-media/' ||
    replace(replace(replace(replace(replace(o.name, ' ', '%20'), '#', '%23'), '(', '%28'), ')', '%29'), '''', '%27'),
  CASE
    WHEN o.owner_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM auth.users u WHERE u.id = o.owner_id::uuid
    ) THEN o.owner_id::uuid
    ELSE NULL
  END,
  CASE
    WHEN COALESCE(o.metadata->>'mimetype', '') LIKE 'video/%' THEN 'video'
    WHEN COALESCE(o.metadata->>'mimetype', '') LIKE 'audio/%' THEN 'audio'
    WHEN COALESCE(o.metadata->>'mimetype', '') LIKE 'image/%'
      OR o.name ~* '\.(png|jpe?g|gif|webp|svg|bmp)$' THEN 'image'
    ELSE 'document'
  END,
  regexp_replace(o.name, '^.*/', ''),
  NULLIF(o.metadata->>'size', '')::bigint,
  o.created_at
FROM storage.objects o
WHERE o.bucket_id = 'family-media'
  AND NOT EXISTS (
    SELECT 1
    FROM public.media m
    WHERE replace(m.url, '%20', ' ') LIKE '%' || o.name || '%'
  );
