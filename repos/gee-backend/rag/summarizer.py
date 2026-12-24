def summarize_chunks(chunks):
    summaries = []

    for chunk in chunks:
        ndvi_vals = [
            float(d["NDVI"])
            for d in chunk
            if d.get("NDVI") is not None and -1.0 <= float(d["NDVI"]) <= 1.0
        ]

        if not ndvi_vals:
            continue

        start = ndvi_vals[0]
        end = ndvi_vals[-1]

        trend = "increasing" if end > start else "decreasing" if end < start else "stable"

        max_val = max(ndvi_vals)
        min_val = min(ndvi_vals)

        summaries.append(
            f"NDVI is {trend} (start: {start:.4f}, end: {end:.4f}), "
            f"max: {max_val:.4f}, min: {min_val:.4f}"
        )

    return "\n".join(summaries)