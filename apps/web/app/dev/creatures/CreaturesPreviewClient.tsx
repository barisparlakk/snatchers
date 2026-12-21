"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BANK_VALUE_RATE_PCT,
  MUTATIONS,
  MUTATION_BY_ID,
  RARITIES,
  RARITY_BY_ID,
  SPECIES,
  SPECIES_BY_ID,
  type SpeciesId,
} from "shared";
import {
  MUTATION_VISUALS,
  RARITY_VISUALS,
  type CreatureMotionMode,
} from "@/game/render/shaders/constants";
import type {
  PreviewController,
  PreviewLayoutMode,
  RendererPreference,
  SelectedSpecimen,
} from "./previewScene";
import styles from "./creatures.module.css";

const MOTION_OPTIONS: readonly { value: CreatureMotionMode; label: string }[] = [
  { value: "idle", label: "Idle bob" },
  { value: "carry", label: "Carried wobble" },
  { value: "static", label: "Static" },
];

export function CreaturesPreviewClient() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<PreviewController | null>(null);

  const [layout, setLayout] = useState<PreviewLayoutMode>("matrix");
  const [focusSpeciesId, setFocusSpeciesId] = useState<SpeciesId>(11);
  const [motion, setMotion] = useState<CreatureMotionMode>("idle");
  const [rendererPref, setRendererPref] = useState<RendererPreference>("webgl");
  const [actualRenderer, setActualRenderer] = useState<"webgl" | "canvas" | "loading">("loading");
  const [renderedCount, setRenderedCount] = useState<number>(0);
  const [selected, setSelected] = useState<SelectedSpecimen>({
    speciesId: 11,
    rarityId: 3,
    mutationId: 3,
  });

  // Mount (or remount when switching WebGL vs Canvas renderer)
  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    let cancelled = false;
    let instance: PreviewController | null = null;

    void import("./previewScene").then(({ mountCreaturePreview }) => {
      if (cancelled) return;
      instance = mountCreaturePreview(container, {
        rendererPreference: rendererPref,
        layout,
        focusSpeciesId,
        motion,
        selected,
        onReady: (info) => {
          if (cancelled) return;
          setActualRenderer(info.actualRenderer);
          setRenderedCount(info.renderedCount);
        },
        onSelect: (specimen) => {
          if (cancelled) return;
          setSelected(specimen);
          setFocusSpeciesId(specimen.speciesId);
        },
      });
      controllerRef.current = instance;
    });

    return () => {
      cancelled = true;
      instance?.destroy();
      controllerRef.current = null;
    };
  }, [rendererPref]);

  useEffect(() => {
    controllerRef.current?.setMotion(motion);
  }, [motion]);

  useEffect(() => {
    controllerRef.current?.setLayout(layout, focusSpeciesId);
  }, [layout, focusSpeciesId]);

  useEffect(() => {
    controllerRef.current?.setSelected(selected);
  }, [selected]);

  const specimenStats = useMemo(() => {
    const species = SPECIES_BY_ID[selected.speciesId];
    const rarity = RARITY_BY_ID[selected.rarityId];
    const mutation = MUTATION_BY_ID[selected.mutationId];
    const buyPrice = species.basePrice * rarity.priceMultiplier;
    const incomePerSec =
      species.baseIncomePerSec * rarity.incomeMultiplier * mutation.incomeMultiplier;
    const bankValue = Math.round(
      (buyPrice * mutation.incomeMultiplier * BANK_VALUE_RATE_PCT) / 100,
    );
    return { species, rarity, mutation, buyPrice, incomePerSec, bankValue };
  }, [selected]);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Snatchers Creature Catalog</h1>
          <p className={styles.subtitle}>
            All 12 original species rendered live in Phaser across 4 rarities and 4 mutations (192 states).
          </p>
        </div>

        <div className={styles.controls} role="toolbar" aria-label="Preview controls">
          <div className={styles.controlGroup} role="group" aria-label="Layout mode">
            <button
              type="button"
              className={layout === "matrix" ? styles.buttonActive : styles.button}
              aria-pressed={layout === "matrix"}
              onClick={() => setLayout("matrix")}
            >
              All 192 matrix
            </button>
            <button
              type="button"
              className={layout === "single" ? styles.buttonActive : styles.button}
              aria-pressed={layout === "single"}
              onClick={() => setLayout("single")}
            >
              Single species 4×4
            </button>
          </div>

          <div className={styles.controlGroup} role="group" aria-label="Motion mode">
            {MOTION_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={motion === opt.value ? styles.buttonActive : styles.button}
                aria-pressed={motion === opt.value}
                onClick={() => setMotion(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className={styles.controlGroup} role="group" aria-label="Renderer mode">
            <button
              type="button"
              className={rendererPref === "webgl" ? styles.buttonActive : styles.button}
              aria-pressed={rendererPref === "webgl"}
              onClick={() => setRendererPref("webgl")}
            >
              WebGL shaders
            </button>
            <button
              type="button"
              className={rendererPref === "canvas" ? styles.buttonActive : styles.button}
              aria-pressed={rendererPref === "canvas"}
              onClick={() => setRendererPref("canvas")}
            >
              Canvas fallback
            </button>
          </div>

          <button
            type="button"
            className={styles.actionButton}
            onClick={() =>
              controllerRef.current?.triggerLegendary(selected.speciesId, selected.mutationId)
            }
          >
            Test legendary banner
          </button>
        </div>
      </header>

      <section className={styles.inspector} aria-label="Selected specimen details">
        <div className={styles.inspectorIdentity}>
          <span className={styles.inspectorName}>{specimenStats.species.name}</span>
          <span
            className={styles.tag}
            style={{ borderColor: RARITY_VISUALS[specimenStats.rarity.id].badgeHex }}
          >
            {specimenStats.rarity.name}
          </span>
          <span
            className={styles.tag}
            style={{ borderColor: MUTATION_VISUALS[specimenStats.mutation.id].badgeHex }}
          >
            {specimenStats.mutation.name === "None"
              ? "Base coat"
              : `${specimenStats.mutation.name} mutation`}
          </span>
        </div>

        <dl className={styles.metrics}>
          <div className={styles.metric}>
            <dt>Conveyor price</dt>
            <dd>{specimenStats.buyPrice.toLocaleString()}</dd>
          </div>
          <div className={styles.metric}>
            <dt>Income / sec</dt>
            <dd>{specimenStats.incomePerSec.toLocaleString()}</dd>
          </div>
          <div className={styles.metric}>
            <dt>Bank floor</dt>
            <dd>{specimenStats.bankValue.toLocaleString()}</dd>
          </div>
          <div className={styles.metric}>
            <dt>Active renderer</dt>
            <dd data-testid="renderer-status">
              {actualRenderer === "loading"
                ? "Booting"
                : actualRenderer === "webgl"
                  ? "WebGL pipelines"
                  : "Canvas tint fallback"}
            </dd>
          </div>
          <div className={styles.metric}>
            <dt>Live sprites</dt>
            <dd data-testid="rendered-count">{renderedCount}</dd>
          </div>
        </dl>
      </section>

      {layout === "single" && (
        <nav className={styles.speciesPicker} aria-label="Choose species to inspect">
          {SPECIES.map((sp) => (
            <button
              key={sp.key}
              type="button"
              className={focusSpeciesId === sp.id ? styles.speciesChipActive : styles.speciesChip}
              aria-pressed={focusSpeciesId === sp.id}
              onClick={() => {
                setFocusSpeciesId(sp.id);
                setSelected((prev) => ({ ...prev, speciesId: sp.id }));
              }}
            >
              {sp.name}
            </button>
          ))}
        </nav>
      )}

      <main className={styles.workbench}>
        <div className={styles.scrollFrame}>
          <div className={layout === "matrix" ? styles.matrixFrame : styles.singleFrame}>
            {layout === "matrix" ? (
              <div className={styles.matrixTopHeader}>
                <div className={styles.cornerCell}>Species</div>
                <div className={styles.rarityHeaderTrack}>
                  {RARITIES.map((rarity) => (
                    <div
                      key={rarity.key}
                      className={styles.rarityGroupHeader}
                      style={{ borderBottomColor: RARITY_VISUALS[rarity.id].badgeHex }}
                    >
                      <div className={styles.rarityTitle}>{rarity.name}</div>
                      <div className={styles.mutationSubRow}>
                        {MUTATIONS.map((mut) => (
                          <span key={mut.key} className={styles.mutationSubLabel}>
                            {mut.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className={styles.singleTopHeader}>
                <div className={styles.singleCornerCell}>Rarity</div>
                <div className={styles.singleMutationTrack}>
                  {MUTATIONS.map((mut) => (
                    <div
                      key={mut.key}
                      className={styles.singleMutationHeader}
                      style={{ borderBottomColor: MUTATION_VISUALS[mut.id].badgeHex }}
                    >
                      {mut.name}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className={layout === "matrix" ? styles.matrixBody : styles.singleBody}>
              {layout === "matrix" ? (
                <div className={styles.speciesColumn}>
                  {SPECIES.map((sp) => (
                    <button
                      key={sp.key}
                      type="button"
                      className={
                        selected.speciesId === sp.id
                          ? styles.speciesRowLabelActive
                          : styles.speciesRowLabel
                      }
                      onClick={() => {
                        setSelected((prev) => ({ ...prev, speciesId: sp.id }));
                        setFocusSpeciesId(sp.id);
                      }}
                    >
                      <span className={styles.speciesRowName}>{sp.name}</span>
                      <span className={styles.speciesRowMeta}>
                        {sp.basePrice} cash, {sp.baseIncomePerSec}/s
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className={styles.singleRarityColumn}>
                  {RARITIES.map((rarity) => (
                    <div
                      key={rarity.key}
                      className={styles.singleRarityLabel}
                      style={{ borderLeftColor: RARITY_VISUALS[rarity.id].badgeHex }}
                    >
                      <span className={styles.speciesRowName}>{rarity.name}</span>
                      <span className={styles.speciesRowMeta}>
                        {rarity.incomeMultiplier}× income
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div
                ref={hostRef}
                className={styles.canvasHost}
                data-layout={layout}
                data-renderer={actualRenderer}
                data-count={renderedCount}
              />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
