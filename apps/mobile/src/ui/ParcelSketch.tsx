import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { makeProjector, Position, ringPath, ringsOf } from '../core/geo';
import { colors } from './theme';

/**
 * The parcel's outline drawn from stored data (no map tiles, so it works with no signal),
 * with the trees as dots and, when known, the person's own position.
 */
export function ParcelSketch({
  geometry,
  trees,
  me,
  width,
}: {
  geometry: any;
  trees: Position[];
  me: Position | null;
  width: number;
}) {
  const drawn = useMemo(() => {
    const rings = ringsOf(geometry);
    if (rings.length === 0) return null;
    const points: Position[] = rings.flat();
    // Keep the picture on the parcel; include "me" only when close enough not to shrink the parcel.
    if (me) {
      const near = rings.flat().some((p) => Math.abs(p[0] - me[0]) < 0.01 && Math.abs(p[1] - me[1]) < 0.01);
      if (near) points.push(me);
    }
    const proj = makeProjector(points, width);
    return { proj, paths: rings.map((r) => ringPath(r, proj)), meShown: me && points.includes(me) };
  }, [geometry, me, width]);

  if (!drawn) return null;
  const { proj, paths, meShown } = drawn;
  const dotR = trees.length > 2000 ? 1 : trees.length > 400 ? 1.6 : 2.6;
  return (
    <View style={{ borderRadius: 12, overflow: 'hidden', backgroundColor: '#eef2e8' }}>
      <Svg width={proj.width} height={proj.height}>
        {paths.map((d, i) => (
          <Path key={i} d={d} fill="rgba(47,101,54,0.18)" stroke={colors.brand} strokeWidth={2} />
        ))}
        {trees.slice(0, 5000).map((p, i) => {
          const [x, y] = proj.project(p);
          return <Circle key={i} cx={x} cy={y} r={dotR} fill="#15803d" />;
        })}
        {meShown && me
          ? (() => {
              const [x, y] = proj.project(me);
              return (
                <>
                  <Circle cx={x} cy={y} r={11} fill="rgba(29,78,216,0.25)" />
                  <Circle cx={x} cy={y} r={5.5} fill="#1d4ed8" stroke="#fff" strokeWidth={2} />
                </>
              );
            })()
          : null}
      </Svg>
    </View>
  );
}
