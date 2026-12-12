import type { ClientModule } from 'claude-code'

/** A clear sheet over part of the bar: a right-click posts `menu`, a left-click `press`. */
const RightClick: ClientModule<null, boolean> = (_, surface) => {
  const { Box, Text } = surface.elements
  surface.onPointer(e => {
    if (e.type !== 'down') return
    // ctrl+click is a Mac's other right-click
    if (e.button === 'right' || (e.button === 'left' && e.ctrl)) surface.post('menu')
    else if (e.button === 'left') surface.post('press')
  })
  return (
    <Box width="100%" height="100%">
      <Text> </Text>
    </Box>
  )
}

export default RightClick
