'use strict';

// 沿着依次经过的点匀速走到全程的某个比例.
function along(points, share) {
    const legs = points.slice(1).map((to, index) => Math.hypot(to.x - points[index].x, to.y - points[index].y));
    let left = legs.reduce((sum, length) => sum + length, 0) * share;
    for (const [index, length] of legs.entries()) {
        if (left <= length && length) {
            const { x, y } = points[index], to = points[index + 1];
            return { x: x + (to.x - x) * left / length, y: y + (to.y - y) * left / length };
        }
        left -= length;
    }
    return points.at(-1);
}

const unit = value => Number.isFinite(value) && value >= 0 && value <= 1;
const isPoint = point => unit(point?.x) && unit(point?.y);
// 拖动可以只写终点, 也可以写出中间要经过的每一点.
function routeOf({ at, to, path }) {
    const rest = path ?? [to];
    return Array.isArray(rest) && rest.length && rest.length <= 100 && [at, ...rest].every(isPoint) ? [at, ...rest] : undefined;
}

module.exports = { along, routeOf, isPoint };
