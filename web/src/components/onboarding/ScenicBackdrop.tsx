import { useId } from 'react';

interface Scene {
  sun: { cx: number; cy: number; r: number; gx: string; gy: string; stops: [string, string, string] };
  clouds: { className: string; opacity: number; fill: string; ellipses: [number, number, number, number][] }[];
  hills: [string, string, number][];
}

// One sky per screen: the sun moves across the evening as the operator moves through setup.
const SCENES: Scene[] = [
  {
    sun: { cx: 305, cy: 285, r: 175, gx: '65%', gy: '68%', stops: ['#FFE6B8', '#F8A882', '#F8A882'] },
    clouds: [
      { className: 'onb-cloud-a', opacity: 0.42, fill: '#FFF7EE', ellipses: [[95, 78, 74, 22], [145, 70, 50, 18], [355, 96, 82, 20]] },
      { className: 'onb-cloud-b', opacity: 0.28, fill: '#FFE6D4', ellipses: [[265, 145, 95, 16], [62, 188, 68, 14]] },
    ],
    hills: [
      ['M0,342 Q125,296 245,332 T460,312 L460,440 L0,440 Z', '#5D5982', 0.42],
      ['M0,378 Q155,342 315,376 T460,362 L460,440 L0,440 Z', '#343352', 0.58],
    ],
  },
  {
    sun: { cx: 155, cy: 130, r: 190, gx: '35%', gy: '32%', stops: ['#D7E6FF', '#B99AE6', '#B99AE6'] },
    clouds: [{ className: 'onb-cloud-b', opacity: 0.36, fill: '#FFF7EE', ellipses: [[330, 72, 88, 22], [105, 112, 64, 18]] }],
    hills: [
      ['M0,350 Q165,305 315,342 T460,322 L460,440 L0,440 Z', '#46527A', 0.45],
      ['M0,388 Q185,358 355,388 T460,374 L460,440 L0,440 Z', '#272D45', 0.58],
    ],
  },
  {
    sun: { cx: 240, cy: 270, r: 185, gx: '52%', gy: '62%', stops: ['#FFE8BA', '#F7A786', '#F7A786'] },
    clouds: [{ className: 'onb-cloud-a', opacity: 0.38, fill: '#FFF8F0', ellipses: [[120, 68, 82, 20], [360, 118, 76, 18]] }],
    hills: [
      ['M0,348 Q140,308 280,336 T460,318 L460,440 L0,440 Z', '#5D5982', 0.42],
      ['M0,384 Q165,352 330,384 T460,368 L460,440 L0,440 Z', '#32314E', 0.56],
    ],
  },
  {
    sun: { cx: 290, cy: 205, r: 180, gx: '62%', gy: '48%', stops: ['#FFE9C4', '#EFA79A', '#EFA79A'] },
    clouds: [{ className: 'onb-cloud-b', opacity: 0.36, fill: '#FFF8F0', ellipses: [[100, 90, 80, 20], [335, 70, 74, 17]] }],
    hills: [
      ['M0,346 Q150,302 290,340 T460,316 L460,440 L0,440 Z', '#5B5480', 0.43],
      ['M0,386 Q160,354 325,386 T460,366 L460,440 L0,440 Z', '#302D4A', 0.57],
    ],
  },
  {
    sun: { cx: 330, cy: 145, r: 185, gx: '72%', gy: '35%', stops: ['#FFE6C2', '#E2A4B4', '#E2A4B4'] },
    clouds: [{ className: 'onb-cloud-a', opacity: 0.38, fill: '#FFF7EE', ellipses: [[90, 84, 78, 20], [290, 64, 68, 16]] }],
    hills: [
      ['M0,352 Q130,305 270,342 T460,320 L460,440 L0,440 Z', '#594F7C', 0.44],
      ['M0,390 Q175,358 340,388 T460,372 L460,440 L0,440 Z', '#2E2A46', 0.58],
    ],
  },
  {
    sun: { cx: 230, cy: 315, r: 195, gx: '50%', gy: '74%', stops: ['#FFE0A3', '#F29472', '#8B5CF6'] },
    clouds: [{ className: 'onb-cloud-b', opacity: 0.34, fill: '#FFF7EE', ellipses: [[110, 64, 76, 18], [350, 84, 84, 20]] }],
    hills: [
      ['M0,356 Q145,314 295,348 T460,326 L460,440 L0,440 Z', '#4C446E', 0.46],
      ['M0,392 Q180,362 350,392 T460,378 L460,440 L0,440 Z', '#23203A', 0.62],
    ],
  },
];

/** Twilight scenery behind a screen's floating card. Purely decorative. */
export function ScenicBackdrop({ step }: { step: number }) {
  const id = useId().replace(/:/g, '');
  const scene = SCENES[Math.min(Math.max(step, 1), SCENES.length) - 1];
  const { sun } = scene;
  return (
    <svg className="onb-scenic-art" viewBox="0 0 460 440" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={`onb-sun-${id}`} cx={sun.gx} cy={sun.gy} r="52%">
          <stop offset="0%" stopColor={sun.stops[0]} stopOpacity="0.92" />
          <stop offset="55%" stopColor={sun.stops[1]} stopOpacity="0.46" />
          <stop offset="100%" stopColor={sun.stops[2]} stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle className="onb-sun" cx={sun.cx} cy={sun.cy} r={sun.r} fill={`url(#onb-sun-${id})`} />
      {scene.clouds.map((cloud, i) => (
        <g key={i} className={cloud.className} opacity={cloud.opacity} fill={cloud.fill}>
          {cloud.ellipses.map(([cx, cy, rx, ry]) => (
            <ellipse key={`${cx}-${cy}`} cx={cx} cy={cy} rx={rx} ry={ry} />
          ))}
        </g>
      ))}
      {scene.hills.map(([d, fill, opacity]) => (
        <path key={d} d={d} fill={fill} opacity={opacity} />
      ))}
    </svg>
  );
}
