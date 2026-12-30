import { startTicket } from './ticket'
import { startToday } from './today'

const root = document.getElementById('root')
if (root) {
  if (document.body.dataset.card === 'hoy') startToday(root)
  else startTicket(root)
}
