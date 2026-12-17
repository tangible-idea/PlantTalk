# PlantTalk 케이스 (소형) - XIAO ESP32C3 + AD8232 + 정전용량 토양센서 보드 + 0.96" OLED
#
# Blender 에서 실행:  exec(open("<이 파일 경로>").read())
# "PlantCase" 씬을 새로 만들고(기존 씬은 건드리지 않음) 1 BU = 1 mm 로 만든다.
# 결과: Case_Base(본체), Case_Lid(앞판), Parts 컬렉션(배치 확인용 부품 모형, 출력 X)
#
# 배치 (작게 만들기 위해 2층):
#   바닥     : AD8232(나사 4개, 잭은 -x 벽) + XIAO(받침대+테두리, USB-C 는 +x 벽)
#   앞판 안쪽: OLED(나사 4개, 유리가 창에 붙음) + 토양센서 보드(나사 2개로 매달림, AD8232 위)
#   뚜껑은 테두리 립 + 딸깍 돌기로 끼움(나사 없음)
#   -x 짧은 벽: 3.5mm 잭 + 토양센서 케이블 구멍 (세웠을 때 바닥 쪽), +x 짧은 벽: USB-C
#
# 치수는 판매처마다 다르다. P 표만 실측값으로 고치고 다시 실행하면 된다.
# 좌표: 본체 중심 x=0,y=0, 바닥 아래면 z=0. 앞판(OLED)은 +z 쪽.

import bpy, bmesh, math, os

P = dict(
    # ---- 케이스 ----
    wall=2.0, floor=2.4, lid=2.5,
    inner_x=60.0, inner_y=32.0, inner_h=22.0,
    standoff_h=4.0, standoff_r=2.6, m3_pilot=2.5, m2_pilot=1.7,
    lip_t=1.2, lip_h=2.0, lip_clear=0.2,               # 뚜껑 립 (본체 안쪽 벽에 끼워짐)
    snap_len=10.0, snap_bump=0.45,                      # 긴 벽 양쪽 딸깍 돌기

    # ---- 0.96" SSD1306 I2C OLED (흔한 4핀 보드) ----
    oled_pcb=(27.3, 27.8, 1.2),
    oled_hole_pitch=(23.6, 23.6), oled_hole_d=2.2,
    oled_glass=(26.7, 19.3, 1.5), oled_glass_cy=-0.5,
    oled_window=(24.0, 13.0), oled_window_cy=1.0,
    oled_pos=(14.3, 0.0),
    oled_rot90=True,              # True: 90도 돌림. 핀(화면 윗쪽)이 +x(USB 쪽)을 향함 -> 세웠을 때 USB 쪽이 위

    # ---- AD8232 (빨간 보드, 모서리 구멍 4개, 3.5mm 잭) ----
    ad_pcb=(35.6, 28.0, 1.6),
    ad_hole_inset=3.0,
    ad_pos=(-11.7, 0.0),          # 잭이 -x 벽을 향하도록 놓음
    ad_jack_y=-4.0, ad_jack_above_pcb=3.0, ad_jack_hole_d=7.0,

    # ---- 토양센서 신호 보드 (구멍 2개) : 앞판 안쪽에 매달림 ----
    soil_pcb=(32.0, 22.0, 1.6),
    soil_holes=((-12.0, -7.5), (-12.0, 7.5)),
    soil_pos=(-13.5, 0.0),
    soil_hang=3.0,                # 앞판 안쪽 면에서 PCB 까지 거리(스탠드오프 길이)
    soil_cable_slot=(9.0, 6.0), soil_cable_y=8.0, soil_cable_z=16.5,   # -x 짧은 벽(잭 옆) 케이블 구멍: 폭, 높이, 중심 y, 중심 z

    # ---- XIAO ESP32C3 ----
    xiao_pcb=(21.0, 17.8, 1.0),
    xiao_pos=(19.0, 0.0),
    xiao_platform=2.0, xiao_frame_t=1.2, xiao_frame_h=2.2, xiao_clear=0.3,
    usb_cut=(12.5, 7.0), usb_above_pcb=1.6,
)

SEG = 48

def scene_setup():
    sc = bpy.data.scenes.get("PlantCase") or bpy.data.scenes.new("PlantCase")
    us = sc.unit_settings
    us.system = 'METRIC'; us.scale_length = 0.001; us.length_unit = 'MILLIMETERS'
    for ob in list(sc.collection.all_objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for c in list(sc.collection.children):
        bpy.data.collections.remove(c)
    try:
        bpy.context.window.scene = sc
    except Exception:
        pass
    return sc

def mesh_obj(name, bm, coll):
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me); coll.objects.link(ob); return ob

def box(name, size, center, coll):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x = v.co.x * size[0] + center[0]
        v.co.y = v.co.y * size[1] + center[1]
        v.co.z = v.co.z * size[2] + center[2]
    return mesh_obj(name, bm, coll)

def cyl(name, r, h, x, y, z, coll, axis='Z'):
    """axis Z: z = 아래면. axis X/Y: (x,y,z) = 중심."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=SEG, radius1=r, radius2=r, depth=h)
    for v in bm.verts:
        c = v.co.copy()
        # 회전으로 축을 바꾼다 (좌표만 맞바꾸면 거울상이 되어 면이 뒤집히고 불리언이 실패함)
        if axis == 'X':   c.x, c.z = c.z, -c.x
        elif axis == 'Y': c.y, c.z = c.z, -c.y
        v.co = c
        v.co.x += x; v.co.y += y
        v.co.z += (z + h / 2) if axis == 'Z' else z
    return mesh_obj(name, bm, coll)

def boolean(target, tools, op):
    for t in tools:
        m = target.modifiers.new("b", 'BOOLEAN'); m.operation = op; m.solver = 'EXACT'; m.object = t
        dg = bpy.context.evaluated_depsgraph_get()
        new = bpy.data.meshes.new_from_object(target.evaluated_get(dg))
        old = target.data; target.modifiers.clear(); target.data = new
        bpy.data.meshes.remove(old)
        bpy.data.objects.remove(t, do_unlink=True)

def mat(name, rgba):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.diffuse_color = rgba
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = rgba
    return m

def build():
    sc = scene_setup()
    cc = bpy.data.collections.new("Case"); sc.collection.children.link(cc)
    pc = bpy.data.collections.new("Parts"); sc.collection.children.link(pc)
    w, fl, L = P['wall'], P['floor'], P['lid']
    ix, iy, ih = P['inner_x'], P['inner_y'], P['inner_h']
    ox, oy, oh = ix + 2 * w, iy + 2 * w, ih + fl
    so_top = fl + P['standoff_h']

    # ---------------- 본체 ----------------
    base = box("Case_Base", (ox, oy, oh), (0, 0, oh / 2), cc)
    boolean(base, [box("cut_inner", (ix, iy, ih + 1), (0, 0, fl + (ih + 1) / 2), cc)], 'DIFFERENCE')
    adds, cuts = [], []

    # AD8232 스탠드오프 4개 (보드 모서리 구멍)
    ax, ay, az = P['ad_pcb']; acx, acy = P['ad_pos']; ins = P['ad_hole_inset']
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = acx + sx * (ax / 2 - ins), acy + sy * (ay / 2 - ins)
            adds.append(cyl("standoff", P['standoff_r'], P['standoff_h'], x, y, fl - 0.01, cc))
            cuts.append(cyl("pilot", P['m3_pilot'] / 2, P['standoff_h'] + 1.5, x, y, so_top - P['standoff_h'] - 1.5 + 0.01, cc))

    # XIAO 받침대 + 테두리 (USB 쪽 +x 열림, 반대쪽은 가운데 열려 전선 통과)
    xx, xy, xz = P['xiao_pcb']; xcx, xcy = P['xiao_pos']; c = P['xiao_clear']; t = P['xiao_frame_t']
    plat_top = fl + P['xiao_platform']
    adds.append(box("xiao_platform", (xx, xy, P['xiao_platform']), (xcx, xcy, fl + P['xiao_platform'] / 2 - 0.01), cc))
    fh = P['xiao_platform'] + P['xiao_frame_h']; fz = fl + fh / 2 - 0.01
    for sy in (-1, 1):
        adds.append(box("xiao_rail", (xx + c, t, fh), (xcx - c / 2, xcy + sy * (xy / 2 + c + t / 2), fz), cc))
        adds.append(box("xiao_end", (t, 4.0, fh), (xcx - xx / 2 - c - t / 2, xcy + sy * (xy / 2 + c + t - 2.0), fz), cc))
    for a in adds:
        boolean(base, [a], 'UNION')

    usb_z = plat_top + xz + P['usb_above_pcb']
    cuts.append(box("cut_usb", (w * 4, P['usb_cut'][0], P['usb_cut'][1]), (ox / 2, xcy, usb_z), cc))
    jack_z = so_top + az + P['ad_jack_above_pcb']
    cuts.append(cyl("cut_jack", P['ad_jack_hole_d'] / 2, w * 4, -ox / 2, acy + P['ad_jack_y'], jack_z, cc, axis='X'))
    nw, nh = P['soil_cable_slot']   # JST 플러그가 통과하는 크기. 매달린 토양센서 보드 바로 아래 높이
    cuts.append(box("cut_cable", (w * 4, nw, nh), (-ox / 2, P['soil_cable_y'], P['soil_cable_z']), cc))
    # 딸깍 돌기가 걸리는 홈 (긴 벽 안쪽)
    sz = oh - P['lip_h'] / 2
    for sy in (-1, 1):
        cuts.append(box("snap_groove", (P['snap_len'] + 1.0, (P['snap_bump'] + 0.15) * 2, 1.2),
                        (0, sy * iy / 2, sz), cc))
    for ct in cuts:
        boolean(base, [ct], 'DIFFERENCE')

    # ---------------- 앞판 ----------------
    lid = box("Case_Lid", (ox, oy, L), (0, 0, oh + L / 2), cc)
    ladds, lcuts = [], []
    # 립 (본체 안쪽 벽에 끼워지는 테두리)
    lc, lt, lh = P['lip_clear'], P['lip_t'], P['lip_h']
    lo_x, lo_y = ix - 2 * lc, iy - 2 * lc
    lip = box("lip", (lo_x, lo_y, lh), (0, 0, oh - lh / 2 + 0.01), cc)
    boolean(lip, [box("lip_in", (lo_x - 2 * lt, lo_y - 2 * lt, lh * 3), (0, 0, oh - lh / 2), cc)], 'DIFFERENCE')
    ladds.append(lip)
    for sy in (-1, 1):
        ladds.append(cyl("snap_bump", 0.6, P['snap_len'], 0, sy * (lo_y / 2 + P['snap_bump'] - 0.6), sz, cc, axis='X'))

    # OLED: 유리 두께만큼 스탠드오프 -> 유리가 앞판 안쪽에 닿음, M2 나사
    ocx, ocy = P['oled_pos']; gx, gy, gz = P['oled_glass']
    R = P['oled_rot90']
    def oxy(u, v):   # OLED 좌표(u=가로, v=핀 쪽이 +) -> 월드 x,y
        return (ocx + v, ocy - u) if R else (ocx + u, ocy + v)
    def osz(a, b):
        return (b, a) if R else (a, b)
    hpx, hpy = P['oled_hole_pitch']
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = ocx + sx * hpx / 2, ocy + sy * hpy / 2
            ladds.append(cyl("oled_standoff", 2.2, gz, x, y, oh - gz + 0.01, cc))
            lcuts.append(cyl("oled_pilot", P['m2_pilot'] / 2, gz + L - 1.0, x, y, oh - gz - 0.01, cc))
    # 토양센서 보드: 앞판에 매다는 스탠드오프, M3 나사 (보드 아래에서 위로 조임)
    scx, scy = P['soil_pos']; hang = P['soil_hang']
    for hx, hy in P['soil_holes']:
        x, y = scx + hx, scy + hy
        ladds.append(cyl("soil_standoff", P['standoff_r'], hang, x, y, oh - hang + 0.01, cc))
        lcuts.append(cyl("soil_pilot", P['m3_pilot'] / 2, hang + L - 1.0, x, y, oh - hang - 0.01, cc))
    for a in ladds:
        boolean(lid, [a], 'UNION')

    wx, wy = osz(*P['oled_window']); wcx, wcy = oxy(0, P['oled_window_cy'])
    lcuts.append(box("cut_window", (wx, wy, L * 3), (wcx, wcy, oh + L / 2), cc))
    bm = bmesh.new(); ch = 1.2
    rect = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    vb = [bm.verts.new((wcx + x * wx / 2, wcy + y * wy / 2, oh + L - ch)) for x, y in rect]
    vt = [bm.verts.new((wcx + x * (wx / 2 + ch + 0.6), wcy + y * (wy / 2 + ch + 0.6), oh + L + 0.6)) for x, y in rect]
    bm.faces.new(vb[::-1]); bm.faces.new(vt)
    for i in range(4):
        j = (i + 1) % 4; bm.faces.new((vb[i], vb[j], vt[j], vt[i]))
    lcuts.append(mesh_obj("cut_chamfer", bm, cc))
    for ct in lcuts:
        boolean(lid, [ct], 'DIFFERENCE')

    # ---------------- 부품 모형 (확인용) ----------------
    red, blue, black, metal, glass = (mat("PCB_Red", (0.75, 0.08, 0.06, 1)), mat("PCB_Blue", (0.1, 0.35, 0.6, 1)),
        mat("Black", (0.03, 0.03, 0.03, 1)), mat("Metal", (0.7, 0.7, 0.72, 1)), mat("Glass", (0.05, 0.08, 0.15, 1)))
    def part(name, size, center, m):
        o = box(name, size, center, pc); o.data.materials.append(m); return o
    part("AD8232_PCB", P['ad_pcb'], (acx, acy, so_top + az / 2), red)
    part("AD8232_Jack", (14.0, 6.0, 5.0), (acx - ax / 2 + 7.0 - 0.5, acy + P['ad_jack_y'], jack_z), black)
    spz = P['soil_pcb'][2]
    part("Soil_PCB", P['soil_pcb'], (scx, scy, oh - hang - spz / 2), black)
    part("Soil_JST", (8.0, 6.0, 5.0), (scx + 10.0, scy + 6.0, oh - hang - spz - 2.5), mat("White", (0.9, 0.9, 0.9, 1)))
    part("XIAO_PCB", P['xiao_pcb'], (xcx, xcy, plat_top + xz / 2), blue)
    part("XIAO_Shield", (12.5, 10.5, 2.4), (xcx - 3.0, xcy, plat_top + xz + 1.2), metal)
    part("XIAO_USBC", (7.4, 8.9, 3.2), (xcx + xx / 2 - 3.7 + 1.0, xcy, usb_z), metal)
    opx, opy, opz = P['oled_pcb']
    part("OLED_Glass", (*osz(gx, gy), gz), (*oxy(0, P['oled_glass_cy']), oh - gz / 2), glass)
    part("OLED_PCB", (*osz(opx, opy), opz), (*oxy(0, 0), oh - gz - opz / 2), blue)
    part("OLED_Header", (*osz(10.2, 2.5), 8.5), (*oxy(0, opy / 2 - 1.6), oh - gz - opz - 4.25), black)

    base.data.materials.append(mat("Case_White", (0.85, 0.85, 0.82, 1)))
    lid.data.materials.append(mat("Case_Lid", (0.25, 0.27, 0.3, 1)))
    return base, lid

def export_stl(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    sc = bpy.data.scenes["PlantCase"]
    for name in ("Case_Base", "Case_Lid"):
        ob = sc.objects[name]
        for o in sc.objects: o.select_set(False)
        bpy.context.view_layer.objects.active = ob; ob.select_set(True)
        bpy.ops.wm.stl_export(filepath=os.path.join(out_dir, name + ".stl"), export_selected_objects=True,
                              global_scale=1.0, apply_modifiers=True)
        ob.select_set(False)

if __name__ == "__main__" or True:
    base, lid = build()
