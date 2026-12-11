UPDATE plan_meta
SET value = json_set(
  value,
  '$.completed',
  json((
    SELECT json_group_array(json(
      CASE json_extract(entry.value, '$.code')
        WHEN 'pull' THEN json_set(entry.value, '$.index', 1)
        WHEN 'legs' THEN json_set(entry.value, '$.index', 2)
        WHEN 'rest' THEN json_set(entry.value, '$.index', 3)
        ELSE entry.value
      END
    ))
    FROM json_each(plan_meta.value, '$.completed') AS entry
  ))
)
WHERE key = 'rotation_state'
  AND json_valid(value)
  AND json_type(value, '$.completed') = 'array'
  AND COALESCE(
        (SELECT json(seq.value) FROM plan_meta AS seq
          WHERE seq.key = 'rotation_sequence' AND json_valid(seq.value)),
        '["push","pull","legs","rest","swim"]'
      ) = '["push","pull","legs","rest","swim"]'
  AND NOT EXISTS (
        SELECT 1 FROM json_each(plan_meta.value, '$.completed') AS e
        WHERE e.type <> 'object'
      )
  AND EXISTS (
        SELECT 1 FROM json_each(plan_meta.value, '$.completed') AS e
        WHERE (json_extract(e.value, '$.code') = 'pull' AND json_extract(e.value, '$.index') <> 1)
           OR (json_extract(e.value, '$.code') = 'legs' AND json_extract(e.value, '$.index') <> 2)
           OR (json_extract(e.value, '$.code') = 'rest' AND json_extract(e.value, '$.index') <> 3)
      );
