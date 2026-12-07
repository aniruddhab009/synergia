import math, itertools
def oklch_to_lin(L, C, h):
    a, b = C*math.cos(math.radians(h)), C*math.sin(math.radians(h))
    l_ = L + 0.3963377774*a + 0.2158037573*b; m_ = L - 0.1055613458*a - 0.0638541728*b; s_ = L - 0.0894841775*a - 1.2914855480*b
    l, m, s = l_**3, m_**3, s_**3
    return [4.0767416621*l - 3.3077115913*m + 0.2309699292*s, -1.2684380046*l + 2.6097574011*m - 0.3413193965*s, -0.0041960863*l - 0.7034186147*m + 1.7076147010*s]
def in_gamut(L, C, h): return all(-1e-6 <= v <= 1+1e-6 for v in oklch_to_lin(L, C, h))
def clamp(L, C, h):
    while C > 0 and not in_gamut(L, C, h): C -= 0.001
    return C
def lin_to_oklab(r, g, b):
    l = 0.4122214708*r + 0.5363325363*g + 0.0514459929*b; m = 0.2119034982*r + 0.6806995451*g + 0.1073969566*b; s = 0.0883024619*r + 0.2817188376*g + 0.6299787005*b
    l, m, s = [math.copysign(abs(v)**(1/3), v) for v in (l, m, s)]
    return (0.2104542553*l + 0.7936177850*m - 0.0040720468*s, 1.9779984951*l - 2.4285922050*m + 0.4505937099*s, 0.0259040371*l + 0.7827717662*m - 0.8086757660*s)
# Machado et al. 2009, severity 1.0, applied to linear RGB
CVD = {"normal": None,
 "protan": [[0.152286,1.052583,-0.204868],[0.114503,0.786281,0.099216],[-0.003882,-0.048116,1.051998]],
 "deutan": [[0.367322,0.860646,-0.227968],[0.280085,0.672501,0.047413],[-0.011820,0.042940,0.968881]],
 "tritan": [[1.255528,-0.076749,-0.178779],[-0.078411,0.930809,0.147602],[0.004733,0.691367,0.303900]]}
def sim(lin, M):
    if M is None: return lin
    return [max(0, min(1, sum(M[i][j]*lin[j] for j in range(3)))) for i in range(3)]
def dE(c1, c2, mode):
    a = lin_to_oklab(*sim(oklch_to_lin(*c1), CVD[mode])); b = lin_to_oklab(*sim(oklch_to_lin(*c2), CVD[mode]))
    return 100*math.dist(a, b)
for theme, L in (("dark", 0.74), ("light", 0.52)):
    base = {"R1": 76.8, "R2": 236.2, "R3": 165.5, "R4": 105, "R6": 47.5}
    cols = {k: (L, clamp(L, 0.17, h), h) for k, h in base.items()}
    print(f"\n== {theme} (L={L}) ==")
    cur = (L, clamp(L, 0.17, 244), 244)
    def report(name, c5):
        rows = []
        for mode in CVD:
            d = {k: dE(c5, v, mode) for k, v in cols.items()}
            k = min(d, key=d.get); rows.append(f"{mode}: min {d[k]:.1f} vs {k}")
        print(f"R5 {name} C={c5[1]:.3f} h={c5[2]}: " + "; ".join(rows))
    report("current blue", cur)
    best = None
    for h in range(250, 360, 2):
        c5 = (L, clamp(L, 0.17, h), h)
        worst = min(dE(c5, v, m) for v in cols.values() for m in ("normal", "protan", "deutan"))
        if not best or worst > best[0]: best = (worst, h)
    print("best hue 250-358 by worst-case (normal/protan/deutan):", best)
    for h in (300, 320, 340, 350, best[1]): report(f"hue {h}", (L, clamp(L, 0.17, h), h))
    # existing pairs among R1-R4, R6 for reference (worst case)
    ref = min((dE(a, b, m), ka, kb, m) for (ka, a), (kb, b) in itertools.combinations(cols.items(), 2) for m in ("normal", "protan", "deutan"))
    print("weakest existing pair:", tuple(round(x, 1) if isinstance(x, float) else x for x in ref))
    infra = (L, clamp(L, 0.16, 330), 330)
    print("vs outcome infra (330):", round(dE((L, clamp(L, 0.17, best[1]), best[1]), infra, "normal"), 1))
