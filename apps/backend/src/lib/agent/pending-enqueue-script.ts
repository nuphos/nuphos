/** Parks one message atomically: 1 when it waits (or an identical send already does),
 *  2 when a different one waits under its id.
 *  KEYS: queue, queued sessions, seen marker. ARGV: entry, wake-up key, session, content hash. */
export const ENQUEUE_SCRIPT = `
  redis.call('SADD', KEYS[2], ARGV[3])
  for _, raw in ipairs(ARGV[2] ~= '' and redis.call('LRANGE', KEYS[1], 0, -1) or {}) do
    local ok, item = pcall(cjson.decode, raw)
    if ok and type(item) == 'table' and (item.source == 'app' and 'app ' .. tostring(item.id)
      or item.source == 'agent.resource' and type(item.metadata) == 'table'
      and tostring(item.metadata.resourceUrl) .. ' ' .. tostring(item.renderedText)) == ARGV[2] then
      if ARGV[4] ~= '' and type(item.contentHash) == 'string' and item.contentHash ~= ARGV[4] then
        return 2
      end
      redis.call('SET', KEYS[3], 1, 'EX', 600)
      return 1
    end
  end
  redis.call('RPUSH', KEYS[1], ARGV[1])
  redis.call('SET', KEYS[3], 1, 'EX', 600)
  return 1
`
