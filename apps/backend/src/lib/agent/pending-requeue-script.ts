/**
 * Puts entries back at the front of a session's queue, in one step. KEYS: the queue, the
 * index of queued sessions and a marker of this call. The marker lets a call run once: ioredis
 * sends the script again when its reply is lost, and a message removed meanwhile (Stop, delete,
 * steer) must stay removed. It lives a day, longer than a Redis outage that keeps the call
 * waiting. ARGV: the index member, the id of a head that never left ('' when
 * it did), '1' to leave out what already waits (the same id or resource event), then the
 * entries. Returns the ids left out because a different message waits under them.
 */
export const REQUEUE_SCRIPT = `
  if not redis.call('SET', KEYS[3], 1, 'NX', 'EX', 86400) then return {} end
  local function parse(raw)
    local ok, item = pcall(cjson.decode, raw)
    return ok and type(item) == 'table' and item or nil
  end
  local function event(item)
    return item.source == 'agent.resource' and type(item.metadata) == 'table'
      and item.metadata.resourceUrl
      and tostring(item.metadata.resourceUrl) .. ' ' .. tostring(item.renderedText)
  end
  local from, waiting = 4, false
  local ids, events, back, conflicts = {}, {}, {}, {}
  for _, raw in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do
    local item = parse(raw)
    if item and ARGV[2] ~= '' and not waiting and item.id == ARGV[2] then
      redis.call('LREM', KEYS[1], 1, raw)
      waiting = true
    elseif item and ARGV[3] == '1' then
      ids[tostring(item.id)] = item
      if event(item) then events[event(item)] = true end
    end
  end
  -- A head that was taken back meanwhile stays out.
  if ARGV[2] ~= '' and not waiting then from = 5 end
  for i = from, #ARGV do
    local item = parse(ARGV[i]) or {}
    local same = ids[tostring(item.id)]
    if same then
      if type(same.contentHash) == 'string' and type(item.contentHash) == 'string'
        and same.contentHash ~= item.contentHash then
        table.insert(conflicts, tostring(item.id))
      end
    elseif not (event(item) and events[event(item)]) then
      table.insert(back, ARGV[i])
    end
  end
  for i = #back, 1, -1 do redis.call('LPUSH', KEYS[1], back[i]) end
  if #back > 0 then redis.call('SADD', KEYS[2], ARGV[1]) end
  return conflicts
`
