-- Gallery membership and write permissions also protect the downloadable highlight clips.
update storage.buckets set file_size_limit = greatest(file_size_limit, 12000000),
  allowed_mime_types = array_append(allowed_mime_types, 'video/mp4')
where id = 'galaxy-award-posters' and not public and not ('video/mp4' = any(allowed_mime_types));
