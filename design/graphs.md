# Interactive graphs

Some ideas click only when you see them move: a secant turning into a tangent as $h \to 0$, the kink where $|x|$ stops being differentiable, a curve shifting as a parameter changes. So Claude can put a small interactive graph right into any text it writes in StudyDesk: lessons, Ask answers, side notes and reviews.

## What the student sees

The graph sits inline, right where the argument needs it, like a displayed formula. Under it are sliders for the quantities the idea depends on (such as $h$). Dragging a slider redraws the graph at once. A **Play** button glides the slider for them, so "what happens as $h$ gets smaller" plays out as an animation. Live readouts under the graph show numbers that change with the slider, such as the secant's slope closing in on 2.

Graphs show only where a picture helps, at most one or two per text. A vocabulary lesson never gets one.

### Why inline and not behind a click on a formula

Clicking a formula already means "ask about this" (select-to-reply works everywhere). Making it also open a graph would overload the click and hide the graph from students who never think to click. Inline graphs are seen by everyone, and Claude decides where one belongs, the same way it decides where a worked example goes.

## How it works

Claude writes a `graph` code block holding a short JSON description, not code. The page draws it.

```graph
{"x": [-1, 3], "y": [-1, 9],
 "sliders": [{"name": "h", "min": 0.01, "max": 2, "value": 2}],
 "draw": [
   {"fn": "x^2", "label": "f(x) = x²"},
   {"line": [[1, 1], ["1+h", "(1+h)^2"]], "label": "secant", "dashed": true},
   {"point": [1, 1]}, {"point": ["1+h", "(1+h)^2"]}],
 "show": [{"label": "slope", "value": "((1+h)^2 - 1)/h"}]}
```

- `x`, `y`: the visible window.
- `sliders`: name, range and starting value. Play glides from the starting value to the far end of the range, so Claude picks the direction with the starting value.
- `draw`: `fn` (a curve in x, optionally limited by `domain`), `point` (optionally `hollow` for an excluded point), `line` (through two points, infinite), `segment` (between two points). Each can have a `label` and be `dashed`.
- `show`: readouts, a label and a value.
- Every number can be an expression in `x` and the slider names: `+ - * / ^`, `sin cos tan asin acos atan sinh cosh tanh exp ln log10 sqrt abs floor sign min max`, `pi`, `e`, and implied multiplication (`2x`).

Curves break where the function is undefined or jumps off the window, so $1/(x-4)$ draws as two branches, not one line through the asymptote.

### Why a description and not code Claude writes

The page evaluates the expressions with its own small parser, so text Claude writes can never run as a program in the student's desk. A short description is also cheaper to write than plotting code, and every graph looks the same and follows the light and dark theme.

### Why our own small drawer and not a plotting library

The first version needs curves, points, lines and sliders. A hand-written SVG drawer does that in a few hundred lines with no new dependency. Libraries such as JSXGraph or function-plot would add hundreds of kilobytes to the single-file page, bring their own look, and still need the safe expression parser.

## When something goes wrong

- While an answer is still streaming in, an unfinished graph shows "Drawing the graph…".
- A finished description that can't be drawn (an unknown function, a typo) shows a short note saying so, and the rest of the text stays readable.

## Text around graphs

A graph is not text: select-to-reply ignores it, so note anchors never shift when a graph draws. Its description stays in the message, so Claude sees it when the student asks about a nearby passage. A graph counts as one displayed formula toward a lesson's reading time.

## Later, not in this version

- Asking about a graph directly (click it to open a side note about what it shows).
- Charts of data (bars, histograms) for statistics or economics, and 3D or parametric curves.
- Claude repairing a graph that can't be drawn, the way broken formulas are repaired.
