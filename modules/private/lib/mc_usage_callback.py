# Usage logger for the private-mode proxy (a LiteLLM custom callback).
# It appends one JSON line per successful request: time, model, which key slot served, token counts
# and cost. It never writes prompt or response text, so the usage log holds no conversation data.
# Read by `0to1 keys usage`.
import json, os, threading, time
from litellm.integrations.custom_logger import CustomLogger

LOGPATH = os.environ.get("MC_USAGE_LOG", "/usage/usage.jsonl")
_lock = threading.Lock()


def _int(x):
    try:
        return int(x)
    except Exception:
        return None


def _float(x):
    try:
        return float(x)
    except Exception:
        return None


def _usage(response_obj):
    u = getattr(response_obj, "usage", None)
    if u is None and isinstance(response_obj, dict):
        u = response_obj.get("usage")
    if u is None:
        return (None, None, None)
    get = (lambda k: u.get(k)) if isinstance(u, dict) else (lambda k: getattr(u, k, None))
    tin, tout = _int(get("prompt_tokens")), _int(get("completion_tokens"))
    # cached (cache-read) prompt tokens live under prompt_tokens_details.cached_tokens
    ptd = get("prompt_tokens_details")
    cached = None
    if ptd is not None:
        g2 = (lambda k: ptd.get(k)) if isinstance(ptd, dict) else (lambda k: getattr(ptd, k, None))
        cached = _int(g2("cached_tokens"))
    return (tin, tout, cached)


def slot_for(group, model_info, primary):
    """Which key served? Fallback deployments are named <model>__<slot> or <model>__paid.
    The bare model name is the first key in the chain (MC_PRIMARY_SLOT; streaming calls carry no key)."""
    if group.endswith("__paid"):
        return "PAID"
    if "__" in group:
        return group.split("__", 1)[1]
    if group:
        return primary or (model_info or {}).get("slot")
    return None


class McUsage(CustomLogger):
    def log_success_event(self, kwargs, response_obj, start_time, end_time):
        self._write(kwargs, response_obj)

    async def async_log_success_event(self, kwargs, response_obj, start_time, end_time):
        self._write(kwargs, response_obj)

    def _write(self, kwargs, response_obj):
        try:
            lp = kwargs.get("litellm_params") or {}
            md = lp.get("metadata") or {}
            mi = lp.get("model_info") or {}
            group = md.get("model_group") or ""
            ak = lp.get("api_key") or ""
            tin, tout, cached = _usage(response_obj)
            cached = cached or 0
            # Prefer the proxy's own cost; else compute it from the per-token prices in the config.
            # Cached input is priced at cache_read_input_token_cost; only the rest pays the full rate.
            cost = _float(kwargs.get("response_cost"))
            if not cost:
                cin, cout = _float(mi.get("input_cost_per_token")), _float(mi.get("output_cost_per_token"))
                ccin = _float(mi.get("cache_read_input_token_cost"))
                if cin is not None and cout is not None:
                    uncached_in = max((tin or 0) - cached, 0)
                    cost = uncached_in * cin + cached * (ccin if ccin is not None else cin) + (tout or 0) * cout
            rec = {
                "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "public": group.split("__")[0] or None,
                "group": group or None,
                "slot": slot_for(group, mi, os.environ.get("MC_PRIMARY_SLOT")),
                "key4": ak[-4:] if ak else None,
                "in": tin,
                "cached": cached,
                "out": tout,
                "cost": round(cost, 8) if cost is not None else None,
            }
            line = json.dumps(rec, separators=(",", ":")) + "\n"
            with _lock:
                with open(LOGPATH, "a") as f:
                    f.write(line)
        except Exception as e:  # never break a request over logging
            try:
                with open(LOGPATH + ".err", "a") as f:
                    f.write(repr(e) + "\n")
            except Exception:
                pass


mc_usage = McUsage()
