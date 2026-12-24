def chunk_time_series(data, chunk_size=12):
    chunks = []

    for i in range(0, len(data), chunk_size):
        window = data[i:i + chunk_size]
        if len(window) < 2:
            continue

        values = []
        dates = []

        for row in window:
            raw_val = row.get("NDVI")
            if raw_val is None:
                continue
            try:
                val = float(raw_val)
            except (TypeError, ValueError):
                continue
            if -1.0 <= val <= 1.0:
                values.append(val)
                dates.append(row.get("date", ""))

        if len(values) < 2:
            continue

        start_date = dates[0]
        end_date = dates[-1]
        start_ndvi = values[0]
        end_ndvi = values[-1]
        peak = max(values)
        minimum = min(values)
        peak_date = dates[values.index(peak)]
        min_date = dates[values.index(minimum)]
        avg = sum(values) / len(values)
        change = end_ndvi - start_ndvi

        if change > 0.05:
            trend = "increasing"
        elif change < -0.05:
            trend = "decreasing"
        else:
            trend = "stable"

        rises = [values[j] - values[j - 1] for j in range(1, len(values)) if values[j] > values[j - 1]]
        drops = [values[j] - values[j - 1] for j in range(1, len(values)) if values[j] < values[j - 1]]

        largest_rise = max(rises) if rises else 0.0
        largest_drop = min(drops) if drops else 0.0

        chunk = (
            f"Period: {start_date} to {end_date}\n"
            f"Valid Observations: {len(values)} (missing/masked omitted)\n"
            f"Trend: {trend}\n"
            f"Start NDVI: {start_ndvi:.3f} | End NDVI: {end_ndvi:.3f}\n"
            f"Average NDVI: {avg:.3f}\n"
            f"Peak NDVI: {peak:.3f} on {peak_date}\n"
            f"Minimum NDVI: {minimum:.3f} on {min_date}\n"
            f"Largest Rise: {largest_rise:.3f} | Largest Drop: {largest_drop:.3f}"
        )
        chunks.append(chunk)

    return chunks