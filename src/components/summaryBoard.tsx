"use client";

import { useEffect, useMemo } from "react";
import { baseDateFromGathDe } from "@/lib/snapshot";
import { computePoCalc } from "@/lib/calc/poCalc";
import { buildArrivals, computePoPlan } from "@/lib/calc/poFix";
import { isInSummary } from "@/lib/calc/skuRules";
import { computeShipSummary } from "@/lib/calc/shipSummary";
import type { FilterState } from "@/components/sidebarFilters";
import { useSalesSummary, useForecastMap, usePoManage, usePoBal, EMPTY_SUMMARY } from "@/lib/queries";
import mainSkuData from "@/data/sku-master/MAIN_SKU_260211.json";
import { useLang } from "@/lib/i18n";

type MainSkuRecord = { SKU: string; IsOn: string; Factory: string };
const MAIN_SKU_MAP = new Map<string, MainSkuRecord>(
    (mainSkuData as MainSkuRecord[]).map(r => [r.SKU, r])
);
export default function SummaryBoard({
    filters,
    activeTab,
    onSnapshotDate,
}: {
    filters: FilterState;
    activeTab: "po" | "ship";
    onSnapshotDate?: (date: string | null, gathDe: string | null) => void;
}) {
    const summaryQuery = useSalesSummary(filters.gathDe);
    const forecastMap = useForecastMap();
    const { data: rows, shipRatio84d, trendMedians, trendMediansByWh } = summaryQuery.data ?? EMPTY_SUMMARY;
    const poManageQuery = usePoManage(filters.gathDe);
    const poBalQuery = usePoBal(filters.gathDe);
    const loading = summaryQuery.isPending || (activeTab === "po" && poBalQuery.isPending);
    const { t } = useLang();

    useEffect(() => {
        if (summaryQuery.data) onSnapshotDate?.(summaryQuery.data.snapshotDate, summaryQuery.data.gathDe);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [summaryQuery.data]);

    // 발주 = 보정만 (12-17 현경님): 발주 Table 2 의 발주량 (보정)(캐파·발주 잔량 반영)으로 셈
    const poSummary = useMemo(() => {
        const baseDate = baseDateFromGathDe(filters.gathDe);
        const d = poManageQuery.data;
        let plan = computePoPlan({
            rows, logicMode: filters.logicMode, shipRatio84d, forecastMap, trendMedians, trendMediansByWh, baseDate,
            capacity: filters.capacity, arrivals: d ? buildArrivals(d.intransit, d.plan, baseDate) : null, poBal: poBalQuery.data ?? {}, t,
        }).rows.filter(r => isInSummary(r.sku));   // IsOn FALSE·KEEP 은 요약에 안 셈

        if (filters.skuQuery) {
            const q = filters.skuQuery.toUpperCase();
            plan = plan.filter(r => r.sku.toUpperCase().includes(q));
        }
        if (filters.factory.length > 0) {
            plan = plan.filter(r => filters.factory.includes(MAIN_SKU_MAP.get(r.sku)?.Factory ?? "-"));
        }
        if (filters.warehouse.length > 0) {
            // 창고 필터는 발주 Table 2 처럼 발주 계산 행의 창고로 거른다
            const keep = new Set(computePoCalc(rows, filters.logicMode, shipRatio84d, forecastMap, trendMedians, baseDate).filter(r => filters.warehouse.includes(r.wh)).map(r => r.sku));
            plan = plan.filter(r => keep.has(r.sku));
        }

        const needCount = plan.filter(r => r.poQty > 0).length;
        const totalQty = plan.reduce((sum, r) => sum + r.poQty, 0);
        const healthyCount = plan.length - needCount;

        return { needCount, totalQty, healthyCount };
    }, [rows, filters, shipRatio84d, forecastMap, trendMedians, trendMediansByWh, poManageQuery.data, poBalQuery.data, t]);

    const shipSummary = useMemo(
        () => computeShipSummary(rows, filters, shipRatio84d, forecastMap, trendMediansByWh, baseDateFromGathDe(filters.gathDe)),
        [rows, filters, shipRatio84d, forecastMap, trendMediansByWh],
    );

    if (loading) {
        return (
            <div className="w-full px-2 py-4 text-gray-400">
                {t("요약 데이터 불러오는 중...", "Loading summary...")}
            </div>
        );
    }

    const summary = activeTab === "po" ? poSummary : shipSummary;
    const needLabel = activeTab === "po" ? t("발주 필요 SKU", "SKUs Needing Purchase Order") : t("선적 필요 SKU", "SKUs Needing Shipping Plan");
    const qtyLabel = activeTab === "po" ? t("총 발주 수량", "Total Purchase Order Qty") : t("총 선적 수량", "Total Shipping Plan Qty");

    return (
        <div className="w-full px-2 py-4">
            <div className="flex flex-row justify-between">
                <div className="flex flex-col items-start flex-1">
                    <span>{needLabel}</span>
                    <span className="text-4xl">{summary.needCount.toLocaleString()}</span>
                </div>
                <div className="flex flex-col items-start flex-1">
                    <span>{qtyLabel}</span>
                    <span className="text-4xl">{summary.totalQty.toLocaleString()}EA</span>
                </div>
                <div className="flex flex-col items-start flex-1">
                    <span>{t("정상 SKU수", "Healthy SKUs")}</span>
                    <span className="text-4xl">{summary.healthyCount.toLocaleString()}{t("개", "")}</span>
                </div>
            </div>
        </div>
    );
}
